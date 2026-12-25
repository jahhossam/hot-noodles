import test from "node:test";
import assert from "node:assert/strict";
import { PostgresViewOnceUploadCleanupQueue } from "../src/view-once-upload-cleanup-queue.js";

test("Postgres cleanup queue calls only scoped database functions under the cleanup role", async () => {
  const calls=[];
  const fakeJob={id:"c5c4c27a-8b6a-4e6c-9a6e-8f2e2f6e8a21",upload_session_id:"f1c2a3b4-5d6e-4789-8abc-1234567890ab",bucket_id:"private-media",staging_object_key:"staging/view-once/a.mp4",cover_staging_object_key:null,lease_token:"bbd2c728-f3a1-44df-b22e-0a47d8a8b48f"};
  const client={
    query:async(sql,values=[])=>{
      calls.push({sql,values});
      if(sql.includes("enqueue_expired_view_once_upload_cleanup"))return {rows:[{enqueued:3}]};
      if(sql.includes("claim_view_once_upload_cleanup"))return {rows:[fakeJob]};
      if(sql.includes("heartbeat_view_once_upload_cleanup"))return {rows:[{leased_until:"2026-12-25T12:00:00.000Z"}]};
      if(sql.includes("complete_view_once_upload_cleanup"))return {rows:[{completed:true}]};
      if(sql.includes("fail_view_once_upload_cleanup"))return {rows:[{state:"dead"}]};
      return {rows:[]};
    },
    release:()=>calls.push({sql:"RELEASE"}),
  };
  const pool={connect:async()=>client};
  const queue=new PostgresViewOnceUploadCleanupQueue({pool});
  assert.equal(await queue.enqueueExpired({now:"2026-12-25T12:00:00Z",batchSize:3}),3);
  assert.deepEqual(await queue.claimNext({now:"2026-12-25T12:00:00Z",leaseMs:90000}),fakeJob);
  assert.equal(await queue.heartbeat({jobId:fakeJob.id,leaseToken:fakeJob.lease_token,now:"2026-12-25T12:00:00Z"}),"2026-12-25T12:00:00.000Z");
  assert.equal(await queue.complete({jobId:fakeJob.id,leaseToken:fakeJob.lease_token,now:"2026-12-25T12:00:00Z"}),true);
  assert.equal(await queue.fail({jobId:fakeJob.id,leaseToken:fakeJob.lease_token,now:"2026-12-25T12:00:00Z",errorCode:"permanent_storage_http_403"}),"dead");
  assert.equal(calls.filter(x=>x.sql==='SET LOCAL ROLE "private_media_cleanup_worker"').length,5);
  assert.equal(calls.filter(x=>x.sql==="RELEASE").length,5);
});
