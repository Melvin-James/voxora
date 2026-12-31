import { Link, useSearchParams } from 'react-router';
import { AuthFormCard } from '@/features/auth/components/AuthFormCard';
import { JoinRoomForm } from '@/features/rooms/components/JoinRoomDialog';
import { normalizeRoomCode } from '@/features/rooms/validation/roomSchemas';

export function JoinRoomPage() {
  const [searchParams] = useSearchParams();
  const rawCode = searchParams.get('code') ?? '';
  const initialCode = rawCode ? normalizeRoomCode(rawCode) : '';

  return (
    <AuthFormCard
      badge="Room Access"
      title="Join a Voxora room"
      description="Enter the 6-character Voxora joining code shared by your room host."
      footer={
        <p>
          Looking for your spaces?{' '}
          <Link to="/rooms" className="font-medium text-brand hover:underline">
            Go to My Rooms
          </Link>
        </p>
      }
    >
      <JoinRoomForm initialCode={initialCode} />
    </AuthFormCard>
  );
}
