import type { RoomSummary } from '@/types/api';
import { RoomCard } from './RoomCard';

export interface RoomListProps {
  rooms: ReadonlyArray<RoomSummary>;
}

export function RoomList({ rooms }: RoomListProps) {
  const ownedRooms = rooms.filter((room) => room.role === 'owner');
  const joinedRooms = rooms.filter((room) => room.role === 'member');

  return (
    <div className="space-y-8">
      {ownedRooms.length > 0 ? (
        <section aria-labelledby="owned-rooms-heading" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id="owned-rooms-heading" className="text-base font-semibold text-ink">
              Owned Rooms ({ownedRooms.length})
            </h2>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {ownedRooms.map((room) => (
              <RoomCard key={room.id} room={room} />
            ))}
          </div>
        </section>
      ) : null}

      {joinedRooms.length > 0 ? (
        <section aria-labelledby="joined-rooms-heading" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id="joined-rooms-heading" className="text-base font-semibold text-ink">
              Joined Rooms ({joinedRooms.length})
            </h2>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {joinedRooms.map((room) => (
              <RoomCard key={room.id} room={room} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
