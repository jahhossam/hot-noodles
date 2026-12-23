export const FIXED_NOW = new Date("2026-12-23T12:00:00.000Z");

export const identities = new Set([
  "owner-1",
  "member-1",
  "expired-member-1",
  "suspended-member-1",
  "non-member-1",
  "owner-2",
  "moderator-1",
  ...Array.from({ length: 8 }, (_, index) => `member-load-${index + 1}`),
]);

function syntheticBytes(seed, length = 64 * 1024) {
  const bytes = Buffer.alloc(length);
  const seedBytes = Buffer.from(seed, "utf8");
  for (let i = 0; i < length; i += 1) {
    bytes[i] = seedBytes[i % seedBytes.length] ^ (i % 251);
  }
  return bytes;
}

export const storageSeed = [
  { key: "fixture/view-once/clip-a", bytes: syntheticBytes("synthetic-view-once-clip-a") },
  { key: "fixture/creator-library/library-video-a", bytes: syntheticBytes("synthetic-creator-library-video-a", 256 * 1024) },
  { key: "fixture/creator-library/thumbnails/library-video-a", bytes: syntheticBytes("synthetic-private-thumbnail-a", 8 * 1024) },
];

export const assets = [
  {
    id: "clip-a",
    objectKey: "fixture/view-once/clip-a",
    product: "view_once",
    lifecycleState: "published",
    ownerId: "owner-1",
    publishedAt: new Date("2026-12-23T11:00:00.000Z"),
    expiresAt: new Date("2026-12-23T23:00:00.000Z"),
    removedAt: null,
    contentType: "application/octet-stream",
  },
  {
    id: "library-video-a",
    objectKey: "fixture/creator-library/library-video-a",
    product: "creator_library",
    lifecycleState: "published",
    ownerId: "owner-1",
    publishedAt: new Date("2026-12-20T10:00:00.000Z"),
    expiresAt: null,
    removedAt: null,
    downloadsEnabled: false,
    contentType: "video/mp4",
  },
];

export const memberships = new Map([
  ["member-1:owner-1", {
    memberId: "member-1",
    creatorId: "owner-1",
    status: "active",
    startedAt: new Date("2026-12-20T10:00:00.000Z"),
    expiresAt: new Date("2027-01-20T10:00:00.000Z"),
    suspendedAt: null,
    revokedAt: null,
  }],
  ["expired-member-1:owner-1", {
    memberId: "expired-member-1",
    creatorId: "owner-1",
    status: "active",
    startedAt: new Date("2026-11-20T10:00:00.000Z"),
    expiresAt: new Date("2026-12-22T10:00:00.000Z"),
    suspendedAt: null,
    revokedAt: null,
  }],
  ["suspended-member-1:owner-1", {
    memberId: "suspended-member-1",
    creatorId: "owner-1",
    status: "suspended",
    startedAt: new Date("2026-12-20T10:00:00.000Z"),
    expiresAt: new Date("2027-01-20T10:00:00.000Z"),
    suspendedAt: new Date("2026-12-22T10:00:00.000Z"),
    revokedAt: null,
  }],
  ...Array.from({ length: 8 }, (_, index) => {
    const memberId = `member-load-${index + 1}`;
    return [memberId + ":owner-1", {
      memberId,
      creatorId: "owner-1",
      status: "active",
      startedAt: new Date("2026-12-20T10:00:00.000Z"),
      expiresAt: new Date("2027-01-20T10:00:00.000Z"),
      suspendedAt: null,
      revokedAt: null,
    }];
  }),
]);

export const creatorProfiles = new Map([
  ["owner-1", { creatorId: "owner-1", displayName: "Creator One", bio: "Synthetic creator profile for local access-control modelling.", libraryEnabled: true }],
]);
export const creatorLibraryCatalogue = new Map([
  ["library-video-a", {
    assetId: "library-video-a",
    creatorId: "owner-1",
    title: "Private sample lesson",
    description: "Synthetic catalogue metadata visible only to entitled members.",
    durationSeconds: 420,
    publishedAt: new Date("2026-12-20T10:00:00.000Z"),
    thumbnailObjectKey: "fixture/creator-library/thumbnails/library-video-a",
  }],
]);
