import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PostgresCreatorLibraryVideoRepository } from "../src/postgres-creator-library-video-repository.js";

const DATABASE_URL = process.env.DATABASE_URL;

test("Creator Library video repository runs its full lifecycle against real PostgreSQL", { skip: !DATABASE_URL }, async () => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  const creatorId = randomUUID();
  const uploadId = randomUUID();
  const jobId = randomUUID();
  const mediaId = randomUUID();
  const assetId = randomUUID();
  const sha256 = "ab".repeat(32);
  const now = new Date(Date.now() - 5_000).toISOString();
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const repo = new PostgresCreatorLibraryVideoRepository({ pool });

  try {
    await pool.query("INSERT INTO auth.users (id) VALUES ($1)", [creatorId]);
    await pool.query("INSERT INTO public.profiles (id) VALUES ($1)", [creatorId]);
    await pool.query(
      `INSERT INTO public.media_objects
       (id, owner_id, storage_provider, storage_connection_id, bucket_name,
        object_key, mime_type, size_bytes, status)
       VALUES ($1,$2,'supabase',NULL,'creator-library-private',$3,
               'video/mp4',1024,'ready')`,
      [mediaId, creatorId, `${creatorId}/processed/${mediaId}.mp4`],
    );

    const created = await repo.createUploadSession({
      id: uploadId, creatorId, createdBy: creatorId, contentType: "video/mp4",
      sizeBytes: 1024, sha256: null, expiresAt, now,
    });
    assert.equal(created.state, "created");
    assert.equal(created.stagingObjectKey, `${creatorId}/${uploadId}/source`);

    const visible = await repo.getUploadSession({ uploadId, creatorId, now });
    assert.equal(visible.id, uploadId);

    const uploaded = await repo.markUploadComplete({
      uploadId, creatorId, uploadedAt: now, actualSizeBytes: 1024, actualSha256: sha256,
    });
    assert.equal(uploaded.state, "uploaded");
    assert.equal(uploaded.uploadedSha256, sha256);
    await assert.rejects(
      pool.query(
        "UPDATE private_media.creator_library_upload_sessions SET uploaded_sha256 = $2 WHERE id = $1",
        [uploadId, "cd".repeat(32)],
      ),
      /Verified upload checksum can only be recorded during upload completion/,
    );

    const queued = await repo.enqueueProcessing({ uploadId, creatorId, jobId, now });
    assert.equal(queued.upload.state, "processing");
    assert.equal(queued.job.state, "queued");

    const claimed = await repo.claimNextProcessingJob({ now: new Date(Date.now()).toISOString(), leaseMs: 120_000 });
    assert.equal(claimed.id, jobId);
    assert.equal(claimed.state, "processing");
    assert.ok(claimed.leaseToken);

    const processingInput = await repo.loadProcessingInput({
      uploadSessionId: uploadId, jobId, leaseToken: claimed.leaseToken,
      now: new Date().toISOString(),
    });
    assert.equal(processingInput.sessionId, uploadId);
    assert.equal(processingInput.creatorId, creatorId);
    assert.equal(processingInput.expectedSha256, sha256);
    assert.equal(processingInput.expectedSizeBytes, 1024);

    const heartbeat = await repo.heartbeatProcessingJob({
      jobId, leaseToken: claimed.leaseToken, now: new Date().toISOString(), leaseMs: 120_000,
    });
    assert.equal(heartbeat.id, jobId);

    const completed = await repo.completeProcessingJob({
      jobId, leaseToken: claimed.leaseToken, now: new Date().toISOString(),
      asset: {
        id: assetId, videoMediaId: mediaId, title: "Integration test video",
        description: "Created by disposable PostgreSQL integration test.", durationSeconds: 12.5,
      },
    });
    assert.equal(completed.asset.id, assetId);
    assert.equal(completed.asset.lifecycle, "draft");
    assert.equal(completed.asset.moderation_status, "pending");
    assert.equal(completed.job.state, "completed");

    const persisted = await pool.query(
      `SELECT session.state AS session_state, session.uploaded_sha256,
              job.state AS job_state, asset.lifecycle, asset.moderation_status, asset.video_media_id
       FROM private_media.creator_library_upload_sessions session
       JOIN private_media.creator_library_processing_jobs job
         ON job.upload_session_id = session.id
       JOIN private_media.creator_library_assets asset
         ON asset.upload_session_id = session.id
       WHERE session.id = $1`,
      [uploadId],
    );
    assert.deepEqual(persisted.rows[0], {
      session_state: "processed", uploaded_sha256: sha256, job_state: "completed",
      lifecycle: "draft", moderation_status: "pending", video_media_id: mediaId,
    });

    assert.equal(await repo.heartbeatProcessingJob({
      jobId, leaseToken: claimed.leaseToken, now: new Date().toISOString(),
    }), null, "completed jobs must reject stale worker heartbeats");
    assert.equal(await repo.loadProcessingInput({
      uploadSessionId: uploadId, jobId, leaseToken: claimed.leaseToken,
      now: new Date().toISOString(),
    }), null, "completed jobs must not expose processing input to stale workers");
  } finally {
    await pool.query("DELETE FROM private_media.creator_library_assets WHERE id = $1", [assetId]).catch(() => {});
    await pool.query("DELETE FROM private_media.creator_library_processing_jobs WHERE id = $1", [jobId]).catch(() => {});
    await pool.query("DELETE FROM private_media.creator_library_upload_sessions WHERE id = $1", [uploadId]).catch(() => {});
    await pool.query("DELETE FROM public.media_objects WHERE id = $1", [mediaId]).catch(() => {});
    await pool.query("DELETE FROM auth.users WHERE id = $1", [creatorId]).catch(() => {});
    await pool.end();
  }
});
