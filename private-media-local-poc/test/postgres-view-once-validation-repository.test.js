import test from "node:test";
import assert from "node:assert/strict";
import { PostgresViewOnceValidationQueue, PostgresViewOnceValidationRepository } from "../src/postgres-view-once-validation-repository.js";

const jobId="11111111-1111-4111-8111-111111111111";
const sessionId="22222222-2222-4222-8222-222222222222";
const token="33333333-3333-4333-8333-333333333333";
const ownerId="44444444-4444-4444-8444-444444444444";
function fake(options={}) {
  const calls=[];
  const client={
    async query(sql,params=[]) {
      const q=String(sql).replace(/\s+/g," ").trim();
      calls.push({q,params});
      if(["BEGIN","COMMIT","ROLLBACK"].includes(q)||q.startsWith("SET LOCAL ROLE")) return {rows:[]};
      if(q.includes("FOR UPDATE")) return {rows:options.stale?[]:[{id:jobId}]};
      if(q.includes("UPDATE private_media.view_once_upload_sessions")) return {rows:options.sessionMissing?[]:[{id:sessionId}]};
      if(q.includes("UPDATE private_media.view_once_validation_jobs")) return {rows:options.jobMissing?[]:[{id:jobId}]};
      if(q.includes("SELECT id,owner_id,state,expires_at")) return {rows:[{
        id:sessionId,owner_id:ownerId,state:"processed",expires_at:"2026-12-30T10:00:00Z",
        rights_attested_at:"2026-12-25T10:00:00Z",rights_attested_by:ownerId,
        processed_object_key:"private/view-once-processed/clip.mp4",poster_object_key:"private/view-once-posters/clip.jpg",
        processed_size:"1200",processed_sha256:"a".repeat(64),poster_size:"200",poster_sha256:"b".repeat(64),processed_duration_ms:5000,
      }]};
      throw new Error("Unexpected SQL: "+q);
    },
    release(){},
  };
  return {pool:{async connect(){return client}},calls};
}

test("loads only attested processed media with exact object metadata",async()=>{
  const h=fake(),repo=new PostgresViewOnceValidationRepository({pool:h.pool});
  const result=await repo.loadValidationInput({uploadSessionId:sessionId});
  assert.equal(result.sessionId,sessionId);
  assert.equal(result.ownerId,ownerId);
  assert.equal(result.renditionSize,1200);
  assert.equal(result.posterSize,200);
  assert.ok(h.calls.some(x=>x.q.includes("rights_attested_by=owner_id")));
});

test("validation completion atomically fences session transition and job completion",async()=>{
  const h=fake(),repo=new PostgresViewOnceValidationRepository({pool:h.pool});
  assert.equal(await repo.completeValidationJob({jobId,leaseToken:token,uploadSessionId:sessionId,profile:"hn-view-once-v1",manifestSha256:"c".repeat(64)}),true);
  const session=h.calls.findIndex(x=>x.q.includes("UPDATE private_media.view_once_upload_sessions"));
  const job=h.calls.findIndex(x=>x.q.includes("UPDATE private_media.view_once_validation_jobs"));
  assert.ok(session>=0 && job>session);
  assert.ok(h.calls.some(x=>x.q.includes("SET LOCAL ROLE \"private_media_validator\"")));
  assert.ok(h.calls.some(x=>x.q.includes("leased_until>statement_timestamp()")));
});

test("stale validation lease cannot transition a session",async()=>{
  const h=fake({stale:true}),repo=new PostgresViewOnceValidationRepository({pool:h.pool});
  assert.equal(await repo.completeValidationJob({jobId,leaseToken:token,uploadSessionId:sessionId,profile:"hn-view-once-v1",manifestSha256:"c".repeat(64)}),false);
  assert.ok(!h.calls.some(x=>x.q.includes("UPDATE private_media.view_once_upload_sessions")));
  assert.ok(h.calls.some(x=>x.q==="ROLLBACK"));
});

test("invalid validation evidence is rejected before database access",async()=>{
  const h=fake(),repo=new PostgresViewOnceValidationRepository({pool:h.pool});
  await assert.rejects(repo.completeValidationJob({jobId,leaseToken:token,uploadSessionId:sessionId,profile:"unknown",manifestSha256:"z"}),/evidence or lease metadata is invalid/);
  assert.equal(h.calls.length,0);
});

test("queue claim uses database clock and skip-locked leasing",async()=>{
  const h=fake(),queue=new PostgresViewOnceValidationQueue({pool:h.pool});
  await queue.claimNext({workerId:"validator-1",leaseMs:90_000});
  const sql=h.calls.find(x=>x.q.includes("WITH exhausted"));
  assert.ok(sql.q.includes("FOR UPDATE SKIP LOCKED"));
  assert.ok(sql.q.includes("statement_timestamp()"));
});
