import test from "node:test";
import assert from "node:assert/strict";
import { createViewOnceUploadCleanupWorker } from "../src/view-once-upload-cleanup-worker.js";

const job = {
  id:"c5c4c27a-8b6a-4e6c-9a6e-8f2e2f6e8a21",
  upload_session_id:"f1c2a3b4-5d6e-4789-8abc-1234567890ab",
  bucket_id:"private-media",
  staging_object_key:"staging/view-once/session.mp4",
  cover_staging_object_key:"staging/view-once-covers/session.jpg",
  lease_token:"bbd2c728-f3a1-44df-b22e-0a47d8a8b48f",
};

const queueFor = overrides => ({
  enqueueExpired:async()=>0,
  claimNext:async()=>job,
  heartbeat:async()=>new Date(Date.now()+90000).toISOString(),
  complete:async()=>true,
  fail:async()=> "queued",
  ...overrides,
});

test("cleanup worker deletes only captured staging keys and completes after both succeed", async () => {
  const deleted=[];
  const queue=queueFor();
  const worker=createViewOnceUploadCleanupWorker({
    queue,workerId:"cleanup-test-worker",heartbeatEveryMs:1000,
    storage:{deleteStagingObject:async(key,scope)=>deleted.push({key,scope})},
  });
  const result=await worker.runOnce();
  assert.deepEqual(result,{claimed:true,completed:true,leaseLost:false,enqueued:0});
  assert.deepEqual(deleted.map(x=>x.key),[job.staging_object_key,job.cover_staging_object_key]);
  assert.ok(deleted.every(x=>x.scope.cleanupJobId===job.id && x.scope.leaseToken===job.lease_token));
});

test("cleanup worker retries Storage failures without marking the job complete", async () => {
  const failed=[];
  const queue=queueFor({
    complete:async()=>{throw new Error("must not complete");},
    fail:async input=>{failed.push(input);return "queued";},
  });
  const worker=createViewOnceUploadCleanupWorker({
    queue,workerId:"cleanup-test-worker",
    storage:{deleteStagingObject:async()=>{throw Object.assign(new Error("offline"),{code:"storage_http_503"});}},
  });
  const result=await worker.runOnce();
  assert.equal(result.completed,false);
  assert.equal(result.retryState,"queued");
  assert.equal(failed[0].errorCode,"storage_http_503");
});

test("cleanup worker refuses malformed job keys and fences lost leases", async () => {
  const bad=queueFor({claimNext:async()=>({...job,staging_object_key:"staging/view-once/../other"})});
  const failed=[];
  const worker=createViewOnceUploadCleanupWorker({
    queue:bad,workerId:"cleanup-test-worker",
    storage:{deleteStagingObject:async()=>{throw new Error("must not delete");}},
  });
  const result=await worker.runOnce();
  assert.equal(result.retryState,"queued");
  assert.equal(failed.length,0);

  const lost=queueFor({heartbeat:async()=>null});
  const lostWorker=createViewOnceUploadCleanupWorker({
    queue:lost,workerId:"cleanup-test-worker",heartbeatEveryMs:1000,
    storage:{deleteStagingObject:async()=>new Promise(resolve=>setTimeout(resolve,1100))},
  });
  const lostResult=await lostWorker.runOnce();
  assert.equal(lostResult.leaseLost,true);
});

test("cleanup worker dead-letters permanent Storage authorization failures", async () => {
  let failed;
  const queue=queueFor({
    fail:async input=>{failed=input;return "dead";},
  });
  const worker=createViewOnceUploadCleanupWorker({
    queue,workerId:"cleanup-test-worker",
    storage:{deleteStagingObject:async()=>{throw Object.assign(new Error("denied"),{code:"storage_http_403"});}},
  });
  const result=await worker.runOnce();
  assert.equal(result.retryState,"dead");
  assert.equal(failed.errorCode,"permanent_storage_http_403");
});
