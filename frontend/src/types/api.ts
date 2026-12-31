export interface ApiSuccessResponse<T> {
  success: true;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiValidationDetail {
  location?: 'body' | 'params' | 'query';
  path: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
  error: {
    code: string;
    details?: unknown;
  };
}

export interface HealthStatusData {
  status: 'ok';
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  status: 'pending_verification' | 'active' | 'suspended';
  createdAt: string;
}

export interface RegisterResponseData {
  email: string;
  maskedEmail: string;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}

export interface ResendVerificationResponseData {
  sent: boolean;
  resendCooldownSeconds: number;
}

export interface AuthSessionResponseData {
  user: AuthUser;
  accessToken: string;
  csrfToken: string;
}

export interface CsrfTokenResponseData {
  csrfToken: string;
}

export interface MeResponseData {
  user: AuthUser;
}

export interface LogoutResponseData {
  loggedOut: boolean;
}

export interface LogoutAllResponseData {
  revokedCount: number;
}

export interface ForgotPasswordResponseData {
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}

export interface VerifyPasswordResetOtpResponseData {
  resetToken: string;
  expiresInSeconds: number;
}

export interface ResetPasswordResponseData {
  reset: boolean;
}

export type RoomRole = 'owner' | 'member';

export interface RoomOwner {
  id: string;
  displayName: string;
}

export interface RoomSummary {
  id: string;
  name: string;
  description: string | null;
  code: string;
  owner: RoomOwner;
  role: RoomRole;
  memberCount: number;
  joinedAt: string;
  createdAt: string;
}

export interface RoomDetail extends RoomSummary {
  updatedAt: string;
}

export interface ListMyRoomsResponseData {
  rooms: RoomSummary[];
}

export interface JoinRoomResponseData {
  room: RoomDetail;
  alreadyMember: boolean;
}

export interface LeaveRoomResponseData {
  roomId: string;
  left: boolean;
  deletedRoom: boolean;
}

export type PollStatus = 'draft' | 'active' | 'closed';

export interface PollOption {
  id: string;
  text: string;
}

export interface PollCreator {
  id: string;
  displayName: string;
}

export interface Poll {
  id: string;
  roomId: string;
  question: string;
  options: PollOption[];
  status: PollStatus;
  createdBy: PollCreator;
  publishedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PollPagination {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface ListRoomPollsResponseData {
  polls: Poll[];
  pagination: PollPagination;
}

export interface VoteRecord {
  id: string;
  pollId: string;
  roomId: string;
  optionId: string;
  createdAt: string;
}

export interface PollOptionResult {
  optionId: string;
  text: string;
  votes: number | null;
  percentage: number | null;
}

export interface PollResultsData {
  pollId: string;
  roomId: string;
  status: PollStatus;
  canViewResults: boolean;
  hasVoted: boolean;
  selectedOptionId: string | null;
  resultVersion: number | null;
  totalVotes: number | null;
  options: PollOptionResult[];
  updatedAt: string;
}

export interface CastVoteResponseData {
  vote: VoteRecord;
  results: PollResultsData;
}

export interface ChatMessageSender {
  id: string;
  displayName: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  sender: ChatMessageSender;
  content: string | null;
  clientMessageId: string;
  deleted: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatPagination {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface ListRoomChatMessagesResponseData {
  messages: ChatMessage[];
  pagination: ChatPagination;
}

export interface ChatPresenceUser {
  userId: string;
  displayName: string;
}

export type ChatTypingUser = ChatPresenceUser;
