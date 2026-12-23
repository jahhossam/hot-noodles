import assert from "node:assert/strict";
import pg from "pg";

const connectionString = process.env.PEOPLEKNOW_GATEWAY_DATABASE_URL;
if (!connectionString) {
  throw new Error("PEOPLEKNOW_GATEWAY_DATABASE_URL is required");
}

const parsed = new URL(connectionString);
if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
  throw new Error("Gateway database URL must use PostgreSQL");
}
if (!parsed.searchParams.has("sslmode")) {
  throw new Error("Gateway database URL must explicitly set sslmode=require");
}
if (parsed.searchParams.get("sslmode") !== "require") {
  throw new Error("Gateway database URL must use sslmode=require");
}

const rootCertificate = process.env.PEOPLEKNOW_DATABASE_CA_CERT;
if (!rootCertificate || !rootCertificate.includes("-----BEGIN CERTIFICATE-----")) {
  throw new Error("PEOPLEKNOW_DATABASE_CA_CERT must contain the Supabase database root certificate PEM");
}

// node-postgres currently interprets sslmode=require as verify-full. Supply
// Supabase's downloaded CA explicitly and keep hostname verification enabled.
parsed.searchParams.delete("sslmode");
const pool = new pg.Pool({
  connectionString: parsed.toString(),
  ssl: {
    ca: rootCertificate,
    rejectUnauthorized: true,
  },
  max: 1,
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 1000,
  application_name: "hot-noodles-private-media-gateway-login-poc",
});

try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const identity = await client.query(`
      SELECT session_user AS login_role,
             current_user AS active_role,
             pg_has_role(session_user, 'private_media_gateway', 'MEMBER') AS is_gateway_member,
             has_schema_privilege(session_user, 'private_media', 'USAGE') AS login_schema_usage,
             has_table_privilege(session_user, 'private_media.creator_memberships', 'SELECT') AS login_direct_select
    `);
    const login = identity.rows[0];

    assert.equal(login.login_role, "private_media_gateway_login", "Unexpected database login role");
    assert.equal(login.active_role, "private_media_gateway_login", "Login must not inherit gateway privileges");
    assert.equal(login.is_gateway_member, true, "Login role must be a member of private_media_gateway");
    assert.equal(login.login_schema_usage, false, "Login role must not have direct private schema USAGE");
    assert.equal(login.login_direct_select, false, "Login role must not have direct table SELECT");

    await client.query("SET LOCAL ROLE private_media_gateway");
    const effective = await client.query(`
      SELECT current_user AS active_role,
             has_schema_privilege(current_user, 'private_media', 'USAGE') AS schema_usage,
             has_table_privilege(current_user, 'private_media.creator_memberships', 'SELECT') AS can_select,
             has_table_privilege(current_user, 'private_media.creator_memberships', 'INSERT') AS can_insert,
             has_table_privilege(current_user, 'private_media.creator_memberships', 'UPDATE') AS can_update,
             has_table_privilege(current_user, 'private_media.creator_memberships', 'DELETE') AS can_delete,
             has_table_privilege(current_user, 'private_media.creator_memberships', 'TRUNCATE') AS can_truncate
    `);
    const gateway = effective.rows[0];

    assert.equal(gateway.active_role, "private_media_gateway");
    assert.equal(gateway.schema_usage, true);
    assert.equal(gateway.can_select, true);
    assert.equal(gateway.can_insert, true);
    assert.equal(gateway.can_update, true);
    assert.equal(gateway.can_delete, false);
    assert.equal(gateway.can_truncate, false);

    // A zero-row query proves the hosted role can resolve and access the table
    // without reading or changing any test data.
    await client.query("SELECT 1 FROM private_media.creator_memberships LIMIT 0");
    console.log("Hosted dedicated gateway login and SET ROLE checks passed (read-only; no rows changed).");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
} finally {
  await pool.end();
}
