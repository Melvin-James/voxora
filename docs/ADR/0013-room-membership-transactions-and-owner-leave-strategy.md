# 0013: Room Code Generation, Membership Transactions, and Owner Leave Strategy

- **Status:** Accepted
- **Date:** 2026-12-31

## Context / Problem

Voxora's Room Management foundation introduces two durable MongoDB collections (`rooms` and `room_members`) with strict consistency and authorization invariants:

1. Creating a room must never leave a `Room` document without an `'owner'` row in `room_members`.
2. Joining a room by code must be idempotent, prevent duplicate memberships even under concurrent requests, and normalize human-entered codes safely.
3. A room owner must never leave a room while other members remain, while an empty room left by a sole owner must either stay consistent or be removed safely without racing with a concurrent join.

## Options Considered

- **Option A — Multi-Document MongoDB Transactions + Transactional `memberCount` Serialization + CSPRNG `VX-XXXXXX` Code:**
  - Generate human-friendly codes (`VX-` + 6 unambiguous uppercase characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, ~`8.87e8` code space) with `node:crypto` `randomInt`, enforce uniqueness with `{ code: 1 }`, and retry across aborted transactions up to 5 times on code collision.
  - Wrap `createRoomWithOwner`, `joinRoomByCode`, and `leaveRoom` in MongoDB Atlas replica-set transactions via `runInMongoTransaction`, using `Room.memberCount` updates (`$inc`) and guarded `findOneAndDelete({ _id, ownerId, memberCount: 1 })` to serialize concurrent joins against owner-leave room deletion (eliminating snapshot-isolation write skew).
  - Keep `(roomId, userId)` unique in `room_members`, returning `200 OK` (`alreadyMember: true`) if a user already belongs to the room—even under concurrent duplicate-key `11000` races.
  - When a sole owner (`memberCount === 1`) leaves, atomically delete both `rooms` and `room_members` inside the transaction (`deletedRoom: true`); when any other member remains (`memberCount > 1`), reject with `409 ROOM_OWNER_CANNOT_LEAVE`.
- **Option B — Uncoordinated Application-Level Compensation + Always Reject Owner Leave:**
  - Rejected because manual rollback leaves orphan records under process crashes, omits safe deletion for abandoned single-member rooms, and cannot safely serialize concurrent join vs delete under non-transactional writes.

## Decision

Adopt **Option A** as Voxora's Room Management persistence and lifecycle design.

## Reasons and Trade-offs

- **Pros:** Strong ACID invariants across `rooms` and `room_members`, $O(1)$ membership counts for UI and lifecycle guards without secondary count aggregations, clean write-conflict prevention between concurrent join and sole-owner delete, and zero extra collections.
- **Cons / Trade-offs:** Requires a MongoDB replica-set deployment (verified active on Voxora's MongoDB Atlas cluster; `hasSetName: true`) for multi-document transactions. Automated unit and HTTP suite tests without a live MongoDB server use `InMemoryRoomRepository` with explicit rollback/race hooks and therefore do not substitute for live Atlas transaction testing.

## Consequences

- `backend/src/database/mongodb/mongooseClient.ts` exposes `runInMongoTransaction` reusing `mongoose.connection`.
- `backend/src/modules/rooms/` implements `RoomModel`, `RoomMemberModel`, `MongooseRoomRepository`, `InMemoryRoomRepository`, and single-aggregation My Rooms `$lookup` queries (`$match` -> `$sort` on `(userId, joinedAt)` -> `$lookup`).
- `POST /api/v1/rooms` and `POST /api/v1/rooms/join` enforce Redis IP and per-user rate limits to mitigate room-code brute-force enumeration.
