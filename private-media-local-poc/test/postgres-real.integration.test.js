import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PostgresAccessRepository } from "../src/postgres-access-repository.js";
import { PostgresViewOnceRepository } from "../src/postgres-view-once-repository.js";
import { PostgresViewOnceJobQueue } from "../src/view-once-job-queue.js";
import { PostgresViewOnceProcessingRepository } from "../src/postgres-view-once-processing-repository.js";

// The driver is loaded inside the test callback so ordinary local test discovery stays dependency-free.
const DATABASE_URL = process.env.DATABASE_URL;

test("real PostgreSQL adapter integration", { skip: !DATABASE_URL }, async (t) => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: DATABASE_URL, max: 8 });
  const gatewayUrl = new URL(DATABASE_URL);
  gatewayUrl.username = "private_media_gateway_login";
  gatewayUrl.password = "ci-only-private-media-gateway-password";
  const gatewayPool = new Pool({ connectionString: gatewayUrl.toString(), max: 8 });
  const workerUrl = new URL(DATABASE_URL);
  workerUrl.username = "private_media_worker_login";
  workerUrl.password = "ci-only-private-media-worker-password";
  let workerPool = null;
  const schema = "private_media";
  const now = "2026-12-23T12:00:00.000Z";
  const memberId = randomUUID();
  const creatorId = randomUUID();
  const assetId = "asset-" + randomUUID();
  const sessionId = randomUUID();
  const viewOnceOwnerId = randomUUID();
  const viewOnceViewerA = randomUUID();
  const viewOnceViewerB = randomUUID();
  const viewOnceModeratorId = randomUUID();
  const viewOnceStatusId = randomUUID();
  const viewOnceClipId = randomUUID();
  const cookieHash = "ab".repeat(32);
  const repository = new PostgresAccessRepository({ pool: gatewayPool, databaseRole: "private_media_gateway" });
  const viewOnceRepository = new PostgresViewOnceRepository({ pool: gatewayPool, databaseRole: "private_media_gateway" });
  let workerQueue = null;
  let processingRepository = null;

  try {
    await pool.query(`
      DO $role$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_gateway') THEN
          CREATE ROLE private_media_gateway NOLOGIN NOINHERIT NOBYPASSRLS;
        END IF;
      END
      $role$;
      GRANT private_media_gateway TO postgres;
      DO $login_role$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_gateway_login') THEN
          CREATE ROLE private_media_gateway_login LOGIN NOINHERIT NOBYPASSRLS PASSWORD 'ci-only-private-media-gateway-password';
        END IF;
      END
      $login_role$;
      ALTER ROLE private_media_gateway_login LOGIN NOINHERIT NOBYPASSRLS PASSWORD 'ci-only-private-media-gateway-password';
      GRANT private_media_gateway TO private_media_gateway_login;
      DO $worker_login$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'private_media_worker_login') THEN
          CREATE ROLE private_media_worker_login LOGIN NOINHERIT NOBYPASSRLS PASSWORD 'ci-only-private-media-worker-password';
        END IF;
      END
      $worker_login$;
      ALTER ROLE private_media_worker_login LOGIN NOINHERIT NOBYPASSRLS PASSWORD 'ci-only-private-media-worker-password';
      GRANT private_media_worker TO private_media_worker_login;
      DO $api_roles$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      END
      $api_roles$;
      CREATE SCHEMA IF NOT EXISTS ${schema};
      REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC, anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA ${schema} TO private_media_gateway;
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS private_media.creator_memberships (
        member_id text NOT NULL,
        creator_id text NOT NULL,
        status text NOT NULL CHECK (status IN ('active','suspended','revoked')),
        started_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        suspended_at timestamptz,
        revoked_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (member_id, creator_id)
      );
      CREATE TABLE IF NOT EXISTS private_media.playback_sessions (
        id text PRIMARY KEY,
        viewer_id text NOT NULL,
        creator_id text NOT NULL,
        asset_id text NOT NULL,
        cookie_token_hash bytea NOT NULL CHECK (octet_length(cookie_token_hash) = 32),
        state text NOT NULL CHECK (state IN ('active','revoked','expired')),
        created_at timestamptz NOT NULL,
        last_activity_at timestamptz NOT NULL,
        idle_expires_at timestamptz NOT NULL,
        absolute_expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        expired_at timestamptz,
        CHECK (idle_expires_at <= absolute_expires_at)
      );
      CREATE INDEX IF NOT EXISTS playback_sessions_viewer_creator_active_idx
        ON private_media.playback_sessions(viewer_id, creator_id)
        WHERE state = 'active';
      ALTER TABLE private_media.creator_memberships ENABLE ROW LEVEL SECURITY;
      ALTER TABLE private_media.creator_memberships FORCE ROW LEVEL SECURITY;
      ALTER TABLE private_media.playback_sessions ENABLE ROW LEVEL SECURITY;
      ALTER TABLE private_media.playback_sessions FORCE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS private_media_gateway_memberships ON private_media.creator_memberships;
      DROP POLICY IF EXISTS private_media_gateway_memberships_insert ON private_media.creator_memberships;
      DROP POLICY IF EXISTS private_media_gateway_memberships_update ON private_media.creator_memberships;
      DROP POLICY IF EXISTS private_media_gateway_playback_sessions ON private_media.playback_sessions;
      DROP POLICY IF EXISTS private_media_gateway_playback_sessions_insert ON private_media.playback_sessions;
      DROP POLICY IF EXISTS private_media_gateway_playback_sessions_update ON private_media.playback_sessions;
      CREATE POLICY private_media_gateway_memberships
        ON private_media.creator_memberships FOR SELECT TO private_media_gateway USING (true);
      CREATE POLICY private_media_gateway_memberships_insert
        ON private_media.creator_memberships FOR INSERT TO private_media_gateway WITH CHECK (true);
      CREATE POLICY private_media_gateway_memberships_update
        ON private_media.creator_memberships FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
      CREATE POLICY private_media_gateway_playback_sessions
        ON private_media.playback_sessions FOR SELECT TO private_media_gateway USING (true);
      CREATE POLICY private_media_gateway_playback_sessions_insert
        ON private_media.playback_sessions FOR INSERT TO private_media_gateway WITH CHECK (true);
      CREATE POLICY private_media_gateway_playback_sessions_update
        ON private_media.playback_sessions FOR UPDATE TO private_media_gateway USING (true) WITH CHECK (true);
      REVOKE ALL ON TABLE private_media.creator_memberships, private_media.playback_sessions
        FROM PUBLIC, anon, authenticated, service_role, private_media_gateway;
      GRANT SELECT, INSERT, UPDATE
        ON private_media.creator_memberships, private_media.playback_sessions
        TO private_media_gateway;
    `);

    workerPool = new Pool({ connectionString: workerUrl.toString(), max: 4 });
    workerQueue = new PostgresViewOnceJobQueue({ pool: workerPool });
    processingRepository = new PostgresViewOnceProcessingRepository({ pool: workerPool, databaseRole: "private_media_worker" });

    const roleAudit = await pool.query(`
      SELECT
        (SELECT rolbypassrls FROM pg_roles WHERE rolname='private_media_gateway') AS gateway_bypassrls,
        has_schema_privilege('anon', 'private_media', 'USAGE') AS anon_schema_usage,
        has_schema_privilege('authenticated', 'private_media', 'USAGE') AS authenticated_schema_usage,
        has_schema_privilege('service_role', 'private_media', 'USAGE') AS service_schema_usage,
        has_table_privilege('anon', 'private_media.playback_sessions', 'SELECT') AS anon_select,
        has_table_privilege('authenticated', 'private_media.playback_sessions', 'SELECT') AS authenticated_select,
        has_table_privilege('service_role', 'private_media.playback_sessions', 'SELECT') AS service_select,
        has_table_privilege('private_media_gateway', 'private_media.playback_sessions', 'DELETE') AS gateway_delete,
        (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
         WHERE oid='private_media.playback_sessions'::regclass) AS forced_rls
    `);
    assert.deepEqual(roleAudit.rows[0], {
      gateway_bypassrls: false,
      anon_schema_usage: false,
      authenticated_schema_usage: false,
      service_schema_usage: false,
      anon_select: false,
      authenticated_select: false,
      service_select: false,
      gateway_delete: false,
      forced_rls: true,
    });

    await pool.query(
      "INSERT INTO auth.users (id) VALUES ($1), ($2) ON CONFLICT (id) DO NOTHING",
      [memberId, creatorId],
    );
    await pool.query(
      "INSERT INTO auth.users (id) VALUES ($1), ($2), ($3), ($4) ON CONFLICT (id) DO NOTHING",
      [viewOnceOwnerId, viewOnceViewerA, viewOnceViewerB, viewOnceModeratorId],
    );

    await pool.query(
      `INSERT INTO private_media.creator_memberships
       (member_id, creator_id, status, started_at, expires_at)
       VALUES ($1,$2,'active',$3,$4)`,
      [memberId, creatorId, "2026-12-20T00:00:00.000Z", "2027-01-20T00:00:00.000Z"],
    );

    const session = {
      id: sessionId,
      actorId: memberId,
      creatorId,
      assetId,
      cookieHash,
      state: "active",
      createdAt: now,
      lastActivityAt: now,
      expiresAt: "2026-12-23T12:10:00.000Z",
      absoluteExpiresAt: "2026-12-23T13:00:00.000Z",
    };

    await t.test("View Once claims are transactional, viewer-specific and durable across pools", async () => {
      const status = await viewOnceRepository.createStatus({
        statusId: viewOnceStatusId, ownerId: viewOnceOwnerId, now,
      });
      assert.equal(status.id, viewOnceStatusId);
      await pool.query(
        "INSERT INTO private_media.view_once_moderators (user_id, active) VALUES ($1, true)",
        [viewOnceModeratorId],
      );

      const uploadSessionId = randomUUID();
      const processedKey = "private/view-once-processed/" + viewOnceClipId;
      const posterKey = "private/view-once-posters/" + viewOnceClipId + ".jpg";
      const processedHash = "cd".repeat(32);
      const posterHash = "ef".repeat(32);
      await viewOnceRepository.createUploadSession({
        sessionId: uploadSessionId,
        assetId: viewOnceClipId,
        ownerId: viewOnceOwnerId,
        statusId: viewOnceStatusId,
        expectedSize: 1024,
        expectedSha256: processedHash,
        durationMs: 7_000,
        contentType: "video/mp4",
        stagingObjectKey: "staging/view-once/" + uploadSessionId,
        now,
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      });
      await viewOnceRepository.attestUploadRights({ sessionId: uploadSessionId, ownerId: viewOnceOwnerId });
      await pool.query(
        `UPDATE private_media.view_once_upload_sessions
         SET state='processed', uploaded_size=expected_size, actual_sha256=expected_sha256,
             final_object_key=$2, finalized_at=$3, processed_object_key=$4,
             poster_object_key=$5, processed_size=1024, processed_sha256=$6,
             poster_size=4, poster_sha256=$7, processed_duration_ms=7000
         WHERE id=$1`,
        [uploadSessionId, "private/view-once/" + viewOnceClipId, now,
          processedKey, posterKey, processedHash, posterHash],
      );
      const validationJobId = randomUUID();
      const validationLease = randomUUID();
      await pool.query(
        `INSERT INTO private_media.view_once_validation_jobs (id, upload_session_id)
         VALUES ($1, $2)`,
        [validationJobId, uploadSessionId],
      );
      const validationClient = await pool.connect();
      try {
        await validationClient.query("BEGIN");
        await validationClient.query('SET LOCAL ROLE "private_media_validator"');
        await validationClient.query(
          `UPDATE private_media.view_once_validation_jobs
           SET state='processing', attempts=1, lease_token=$2,
               leased_until=statement_timestamp()+interval '90 seconds'
           WHERE id=$1`,
          [validationJobId, validationLease],
        );
        await validationClient.query(
          `UPDATE private_media.view_once_upload_sessions
           SET state='validated', validation_profile='hn-view-once-v1',
               validation_manifest_sha256=$3, validation_job_id=$2,
               validation_lease_token=$4
           WHERE id=$1`,
          [uploadSessionId, validationJobId, "ab".repeat(32), validationLease],
        );
        await validationClient.query(
          `UPDATE private_media.view_once_validation_jobs
           SET state='completed', lease_token=NULL, leased_until=NULL,
               completed_at=statement_timestamp()
           WHERE id=$1`,
          [validationJobId],
        );
        await validationClient.query("COMMIT");
      } catch (error) {
        await validationClient.query("ROLLBACK");
        throw error;
      } finally { validationClient.release(); }
      await viewOnceRepository.recordModerationPreview({ moderatorId: viewOnceModeratorId, sessionId: uploadSessionId });
      await viewOnceRepository.decideModeration({ moderatorId: viewOnceModeratorId, sessionId: uploadSessionId, decision: "approved" });
      const clip = await viewOnceRepository.publishUploadSession({
        sessionId: uploadSessionId, ownerId: viewOnceOwnerId, now,
      });
      assert.equal(clip.expiresAt, "2026-12-24T00:00:00.000Z");

      const otherGatewayPool = new Pool({ connectionString: gatewayUrl.toString(), max: 2 });
      try {
        const secondGateway = new PostgresViewOnceRepository({
          pool: otherGatewayPool, databaseRole: "private_media_gateway",
        });
        const concurrent = await Promise.all([
          viewOnceRepository.claimClip({
            viewerId: viewOnceViewerA, clipId: viewOnceClipId, leaseId: randomUUID(), cookieTokenHash: "aa".repeat(32),
            now: "2026-12-23T12:01:00.000Z", leaseMs: 30_000,
          }),
          secondGateway.claimClip({
            viewerId: viewOnceViewerA, clipId: viewOnceClipId, leaseId: randomUUID(), cookieTokenHash: "bb".repeat(32),
            now: "2026-12-23T12:01:00.000Z", leaseMs: 30_000,
          }),
        ]);
        assert.equal(concurrent.filter(Boolean).length, 1);
        const winningClaim = concurrent.find(Boolean);
        assert.equal(winningClaim.state, "reserved");
        assert.ok(await viewOnceRepository.getActiveClaim({
          viewerId: viewOnceViewerA, clipId: viewOnceClipId, now: "2026-12-23T12:01:01.000Z",
        }));
        const preloaded = await viewOnceRepository.getActiveClaimByCookie({
          clipId: viewOnceClipId, cookieTokenHash: winningClaim.cookieTokenHash,
          now: "2026-12-23T12:01:01.000Z",
        });
        assert.equal(preloaded.playbackStartedAt, null);
        const started = await viewOnceRepository.startPlaybackByCookie({
          clipId: viewOnceClipId, cookieTokenHash: winningClaim.cookieTokenHash,
          now: "2026-12-23T12:01:01.000Z",
        });
        assert.ok(started.playbackStartedAt);

        const independentViewerClaim = await secondGateway.claimClip({
          viewerId: viewOnceViewerB, clipId: viewOnceClipId, leaseId: randomUUID(), cookieTokenHash: "cc".repeat(32),
          now: "2026-12-23T12:01:00.000Z", leaseMs: 30_000,
        });
        assert.ok(independentViewerClaim);

        const ownerCannotClaim = await viewOnceRepository.claimClip({
          viewerId: viewOnceOwnerId, clipId: viewOnceClipId, leaseId: randomUUID(), cookieTokenHash: "dd".repeat(32),
          now: "2026-12-23T12:01:00.000Z",
        });
        assert.equal(ownerCannotClaim, null);

        const earlyCompletion = await viewOnceRepository.completeClipViewByCookie({
          clipId: viewOnceClipId, cookieTokenHash: winningClaim.cookieTokenHash,
          now: "2026-12-23T12:01:07.000Z",
        });
        assert.equal(earlyCompletion, null);
        const completed = await viewOnceRepository.completeClipViewByCookie({
          clipId: viewOnceClipId, cookieTokenHash: winningClaim.cookieTokenHash,
          now: "2026-12-23T12:01:08.000Z",
        });
        assert.equal(completed.state, "completed");
        assert.equal(await viewOnceRepository.getActiveClaimByCookie({
          clipId: viewOnceClipId, cookieTokenHash: winningClaim.cookieTokenHash,
          now: "2026-12-23T12:01:09.000Z",
        }), null);
        assert.equal(await viewOnceRepository.claimClip({
          viewerId: viewOnceViewerA, clipId: viewOnceClipId, leaseId: randomUUID(), cookieTokenHash: "ee".repeat(32),
          now: "2026-12-23T12:01:11.000Z",
        }), null);

        const ownerRail = await viewOnceRepository.listRail({
          viewerId: viewOnceOwnerId, now: "2026-12-23T12:01:12.000Z",
        });
        const viewerARail = await viewOnceRepository.listRail({
          viewerId: viewOnceViewerA, now: "2026-12-23T12:01:12.000Z",
        });
        const viewerBRail = await viewOnceRepository.listRail({
          viewerId: viewOnceViewerB, now: "2026-12-23T12:01:12.000Z",
        });
        assert.equal(ownerRail[0].availableClipCount, 1);
        assert.equal(ownerRail[0].clips[0].durationMs, 7_000);
        assert.equal(ownerRail[0].clips[0].clipId, viewOnceClipId);
        assert.equal(viewerARail.length, 0);
        assert.equal(viewerBRail[0].availableClipCount, 1);

        const reply = await viewOnceRepository.sendPrivateReply({
          clipId: viewOnceClipId, senderId: viewOnceViewerB, replyId: randomUUID(),
          text: "Nice clip", now: "2026-12-23T12:01:15.000Z",
        });
        assert.equal(reply.text, "Nice clip");
        assert.equal((await viewOnceRepository.listPrivateReplies({
          actorId: viewOnceOwnerId, clipId: viewOnceClipId,
        })).length, 1);
        assert.equal((await viewOnceRepository.listPrivateReplies({
          actorId: viewOnceViewerB, clipId: viewOnceClipId,
        })).length, 1);
        assert.equal((await viewOnceRepository.listPrivateReplies({
          actorId: viewOnceViewerA, clipId: viewOnceClipId,
        })).length, 0);

        const restartedPool = new Pool({ connectionString: gatewayUrl.toString(), max: 2 });
        try {
          const restarted = new PostgresViewOnceRepository({
            pool: restartedPool, databaseRole: "private_media_gateway",
          });
          assert.equal((await restarted.getClip(viewOnceClipId)).objectKey, clip.objectKey);
          assert.equal((await restarted.getClaim({
            viewerId: viewOnceViewerA, clipId: viewOnceClipId,
          })).state, "completed");
          assert.equal((await restarted.listPrivateReplies({
            actorId: viewOnceOwnerId, clipId: viewOnceClipId,
          })).length, 1);
        } finally {
          await restartedPool.end();
        }

        const removed = await viewOnceRepository.removeClip({
          ownerId: viewOnceOwnerId, clipId: viewOnceClipId, now: "2026-12-23T12:02:00.000Z",
        });
        assert.equal(removed.lifecycleState, "removed");
        assert.equal((await viewOnceRepository.listRail({
          viewerId: viewOnceViewerB, now: "2026-12-23T12:02:01.000Z",
        })).length, 0);
      } finally {
        await otherGatewayPool.end();
      }
    });

    await t.test("upload sessions persist and transition atomically across gateway pools", async () => {
      const uploadId = randomUUID();
      const futureClipId = randomUUID();
      const uploadHash = "ef".repeat(32);
      const createdAt = "2026-12-23T12:03:00.000Z";
      const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
      const upload = await viewOnceRepository.createUploadSession({
        sessionId: uploadId,
        assetId: futureClipId,
        ownerId: viewOnceOwnerId,
        statusId: viewOnceStatusId,
        expectedSize: 1024,
        expectedSha256: uploadHash,
        durationMs: 5_000,
        contentType: "video/mp4",
        stagingObjectKey: "staging/view-once/" + uploadId,
        now: createdAt,
        expiresAt,
      });
      assert.equal(upload.state, "created");
      assert.equal(upload.assetId, futureClipId);
      assert.equal(await viewOnceRepository.getUploadSession({ sessionId: uploadId, ownerId: viewOnceViewerA }), null);

      assert.equal(await viewOnceRepository.attestUploadRights({
        sessionId: uploadId, ownerId: viewOnceViewerA,
      }), null);
      const attested = await viewOnceRepository.attestUploadRights({
        sessionId: uploadId, ownerId: viewOnceOwnerId,
      });
      assert.equal(attested.rightsAttestedBy, viewOnceOwnerId);
      assert.ok(attested.rightsAttestedAt);
      const repeatedAttestation = await viewOnceRepository.attestUploadRights({
        sessionId: uploadId, ownerId: viewOnceOwnerId,
      });
      assert.equal(repeatedAttestation.rightsAttestedAt, attested.rightsAttestedAt);

      const competingPool = new Pool({ connectionString: gatewayUrl.toString(), max: 2 });
      try {
        const competingRepository = new PostgresViewOnceRepository({
          pool: competingPool, databaseRole: "private_media_gateway",
        });
        const receiving = await Promise.all([
          viewOnceRepository.transitionUploadSession({
            sessionId: uploadId, ownerId: viewOnceOwnerId,
            fromState: "created", toState: "receiving", now: "2026-12-23T12:03:01.000Z",
          }),
          competingRepository.transitionUploadSession({
            sessionId: uploadId, ownerId: viewOnceOwnerId,
            fromState: "created", toState: "receiving", now: "2026-12-23T12:03:01.000Z",
          }),
        ]);
        assert.equal(receiving.filter(Boolean).length, 1);

        const uploaded = await viewOnceRepository.transitionUploadSession({
          sessionId: uploadId, ownerId: viewOnceOwnerId,
          fromState: "receiving", toState: "uploaded",
          patch: { uploadedSize: 1024, actualSha256: uploadHash },
          now: "2026-12-23T12:03:02.000Z",
        });
        assert.equal(uploaded.state, "uploaded");

        const finalizing = await viewOnceRepository.transitionUploadSession({
          sessionId: uploadId, ownerId: viewOnceOwnerId,
          fromState: "uploaded", toState: "finalizing",
          now: "2026-12-23T12:03:03.000Z",
        });
        assert.equal(finalizing.state, "finalizing");
        const recoveryAttempts = await Promise.all([
          viewOnceRepository.reclaimStaleFinalizingUploadSession({
            sessionId: uploadId, ownerId: viewOnceOwnerId,
            now: "2026-12-23T12:08:03.001Z", staleAfterMs: 5 * 60 * 1000,
          }),
          competingRepository.reclaimStaleFinalizingUploadSession({
            sessionId: uploadId, ownerId: viewOnceOwnerId,
            now: "2026-12-23T12:08:03.001Z", staleAfterMs: 5 * 60 * 1000,
          }),
        ]);
        assert.equal(recoveryAttempts.filter(Boolean).length, 1);
        const finalizedSession = await viewOnceRepository.finalizeUploadSessionAndEnqueueJob({
          sessionId: uploadId, ownerId: viewOnceOwnerId,
          patch: {
            finalObjectKey: "private/view-once/" + futureClipId,
            coverObjectKey: null,
            finalizedAt: "2026-12-23T12:08:03.500Z",
          },
          now: "2026-12-23T12:08:03.500Z",
        });
        assert.equal(finalizedSession.state, "finalized");
        const queuedJob = await pool.query(
          `SELECT upload_session_id, state, attempts
           FROM private_media.view_once_processing_jobs WHERE upload_session_id = $1`,
          [uploadId],
        );
        assert.deepEqual(queuedJob.rows[0], {
          upload_session_id: uploadId, state: "queued", attempts: 0,
        });
        assert.equal(await viewOnceRepository.finalizeUploadSessionAndEnqueueJob({
          sessionId: uploadId, ownerId: viewOnceOwnerId,
          patch: {
            finalObjectKey: "private/view-once/" + futureClipId,
            coverObjectKey: null,
            finalizedAt: "2026-12-23T12:08:03.600Z",
          },
          now: "2026-12-23T12:08:03.600Z",
        }), null);
        const jobCount = await pool.query(
          `SELECT count(*)::integer AS count
           FROM private_media.view_once_processing_jobs WHERE upload_session_id = $1`,
          [uploadId],
        );
        assert.equal(jobCount.rows[0].count, 1);

        const claimedJob = await workerQueue.claimNext({
          workerId: "postgres-integration-worker",
          now: "2026-12-23T12:08:03.700Z",
          leaseMs: 90_000,
        });
        assert.equal(claimedJob.upload_session_id, uploadId);
        const processingInput = await processingRepository.loadProcessingInput({
          uploadSessionId: uploadId, now: "2026-12-23T12:08:03.710Z",
        });
        assert.equal(processingInput.state, "finalized");
        assert.equal(processingInput.expectedSize, 1024);

        const workerClient = await workerPool.connect();
        try {
          await workerClient.query("BEGIN");
          await workerClient.query('SET LOCAL ROLE "private_media_worker"');
          const forbiddenValidation = await workerClient.query(
            "UPDATE private_media.view_once_upload_sessions SET state='validated' WHERE id=$1",
            [uploadId],
          ).catch(error => {
            if (["42501", "23514"].includes(error.code)) return { deniedByDatabase: true };
            throw error;
          });
          assert.ok(
            forbiddenValidation.deniedByDatabase === true || forbiddenValidation.rowCount === 0,
            "processing worker must be denied validation by an error or a zero-row RLS result",
          );
          await workerClient.query("ROLLBACK");
        } finally { workerClient.release(); }

        assert.equal(await processingRepository.completeProcessingJob({
          jobId: claimedJob.id,
          leaseToken: claimedJob.lease_token,
          uploadSessionId: uploadId,
          rendition: { objectKey: `private/view-once-processed/${uploadId}.mp4`, size: 900,
            sha256: "ab".repeat(32), contentType: "video/mp4" },
          poster: { objectKey: `private/view-once-posters/${uploadId}.jpg`, size: 120,
            sha256: "cd".repeat(32), contentType: "image/jpeg" },
          durationMs: 4_900,
          now: "2026-12-23T12:08:03.800Z",
        }), true);

        assert.equal(await viewOnceRepository.transitionUploadSession({
          sessionId: uploadId, ownerId: viewOnceOwnerId,
          fromState: "processed", toState: "validated",
          now: "2026-12-23T12:08:03.900Z",
        }), null);
        assert.equal(await viewOnceRepository.publishUploadSession({
          sessionId: uploadId, ownerId: viewOnceOwnerId, now: "2026-12-23T12:08:04.000Z",
        }), null);
        const persisted = await viewOnceRepository.getUploadSession({ sessionId: uploadId, ownerId: viewOnceOwnerId });
        assert.equal(persisted.state, "processed");
        assert.equal(persisted.processedObjectKey, `private/view-once-processed/${uploadId}.mp4`);
        assert.equal(persisted.posterObjectKey, `private/view-once-posters/${uploadId}.jpg`);

        const freshPool = new Pool({ connectionString: gatewayUrl.toString(), max: 2 });
        try {
          const freshRepository = new PostgresViewOnceRepository({
            pool: freshPool, databaseRole: "private_media_gateway",
          });
          const persisted = await freshRepository.getUploadSessionByAssetId({
            assetId: futureClipId, ownerId: viewOnceOwnerId,
          });
          assert.equal(persisted.state, "processed");
          assert.equal(persisted.stagingObjectKey, "staging/view-once/" + uploadId);
          assert.equal(persisted.processedObjectKey, `private/view-once-processed/${uploadId}.mp4`);
          assert.equal(await freshRepository.getClip(futureClipId), null);
        } finally {
          await freshPool.end();
        }
      } finally {
        await competingPool.end();
      }
    });

    await t.test("membership-gated session creation and native media authorization", async () => {
      const created = await repository.createAuthorizedPlaybackSession(session, now);
      assert.equal(created.id, sessionId);
      assert.equal(created.cookieHash, cookieHash);

      const authorized = await repository.authorizePlaybackRequest({
        sessionId, actorId: memberId, assetId, now: "2026-12-23T12:02:00.000Z", idleTtlMs: 600_000,
      });
      assert.equal(authorized.id, sessionId);
      assert.equal(authorized.expiresAt, "2026-12-23T12:12:00.000Z");

      const wrongAsset = await repository.authorizePlaybackRequest({
        sessionId, actorId: memberId, assetId: "another-asset", now: "2026-12-23T12:03:00.000Z", idleTtlMs: 600_000,
      });
      assert.equal(wrongAsset, null);
    });

    await t.test("membership suspension revokes sessions and blocks subsequent media requests", async () => {
      const suspended = await repository.transitionMembership({
        memberId, creatorId, status: "suspended", now: "2026-12-23T12:04:00.000Z",
      });
      assert.equal(suspended.status, "suspended");

      const denied = await repository.authorizePlaybackRequest({
        sessionId, actorId: memberId, assetId, now: "2026-12-23T12:05:00.000Z", idleTtlMs: 600_000,
      });
      assert.equal(denied, null);
      const stored = await repository.getPlaybackSession(sessionId);
      assert.equal(stored.state, "revoked");
    });

    await t.test("database state is visible from a fresh pool", async () => {
      await pool.query(
        `UPDATE private_media.creator_memberships SET status='active', suspended_at=NULL
         WHERE member_id=$1 AND creator_id=$2`,
        [memberId, creatorId],
      );
      const secondId = randomUUID();
      await repository.createAuthorizedPlaybackSession({
        ...session, id: secondId, createdAt: "2026-12-23T12:06:00.000Z",
        lastActivityAt: "2026-12-23T12:06:00.000Z",
      }, "2026-12-23T12:06:00.000Z");
      const restartedPool = new Pool({ connectionString: gatewayUrl.toString(), max: 2 });
      try {
        const afterRestart = new PostgresAccessRepository({ pool: restartedPool, databaseRole: "private_media_gateway" });
        const persisted = await afterRestart.getPlaybackSession(secondId);
        assert.equal(persisted.id, secondId);
        assert.equal(persisted.actorId, memberId);
        assert.equal(persisted.assetId, assetId);
      } finally {
        await restartedPool.end();
      }
    });

    await t.test("failed transaction rolls back and connection remains usable", async () => {
      const duplicate = { ...session, id: sessionId };
      await assert.rejects(repository.createPlaybackSession(duplicate));
      const result = await pool.query("SELECT 1 AS ok");
      assert.equal(result.rows[0].ok, 1);
    });

    await t.test("concurrent authorization and suspension leave access revoked", async () => {
      await pool.query(
        `UPDATE private_media.creator_memberships SET status='active', suspended_at=NULL
         WHERE member_id=$1 AND creator_id=$2`,
        [memberId, creatorId],
      );
      const anotherId = randomUUID();
      await repository.createAuthorizedPlaybackSession({
        ...session, id: anotherId, createdAt: "2026-12-23T12:07:00.000Z",
        lastActivityAt: "2026-12-23T12:07:00.000Z",
      }, "2026-12-23T12:07:00.000Z");

      const outcomes = await Promise.all([
        repository.authorizePlaybackRequest({
          sessionId: anotherId, actorId: memberId, assetId,
          now: "2026-12-23T12:08:00.000Z", idleTtlMs: 600_000,
        }),
        repository.transitionMembership({
          memberId, creatorId, status: "revoked", now: "2026-12-23T12:08:00.000Z",
        }),
      ]);
      assert.ok(outcomes[1]);
      const afterRace = await repository.authorizePlaybackRequest({
        sessionId: anotherId, actorId: memberId, assetId,
        now: "2026-12-23T12:09:00.000Z", idleTtlMs: 600_000,
      });
      assert.equal(afterRace, null);
      assert.equal((await repository.getPlaybackSession(anotherId)).state, "revoked");
    });
  } finally {
    await pool.query("DELETE FROM private_media.playback_sessions WHERE viewer_id = $1", [memberId]).catch(() => {});
    await pool.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [[viewOnceOwnerId, viewOnceViewerA, viewOnceViewerB]]).catch(() => {});
    await pool.query("DELETE FROM private_media.creator_memberships WHERE member_id = $1", [memberId]).catch(() => {});
    await workerPool?.end().catch(() => {});
    await gatewayPool.end().catch(() => {});
    await pool.end().catch(() => {});
  }
});
