import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { PollModel } from '../../src/modules/polls/models/poll.model.js';
import {
  createPollBodySchema,
  decodePollCursor,
  editPollBodySchema,
  encodePollCursor,
  listRoomPollsQuerySchema,
  roomPollItemParamsSchema,
  roomPollsParamsSchema,
} from '../../src/modules/polls/polls.validators.js';

describe('Poll Validation & Schema', () => {
  it('validates and trims create poll inputs while rejecting empty, long, unknown, or duplicate values', () => {
    const valid = createPollBodySchema.parse({
      question: '  Which framework should we benchmark next?  ',
      options: ['  React  ', 'Vue', 'Svelte'],
    });

    expect(valid).toEqual({
      question: 'Which framework should we benchmark next?',
      options: ['React', 'Vue', 'Svelte'],
    });

    expect(() =>
      createPollBodySchema.parse({
        question: '   ',
        options: ['A', 'B'],
      }),
    ).toThrow(/required/i);

    expect(() =>
      createPollBodySchema.parse({
        question: 'a'.repeat(201),
        options: ['A', 'B'],
      }),
    ).toThrow(/200/);

    expect(() =>
      createPollBodySchema.parse({
        question: 'Only one option',
        options: ['Solo'],
      }),
    ).toThrow(/at least 2/);

    expect(() =>
      createPollBodySchema.parse({
        question: 'Too many options',
        options: Array.from({ length: 11 }, (_, idx) => `Opt ${idx + 1}`),
      }),
    ).toThrow(/at most 10/);

    expect(() =>
      createPollBodySchema.parse({
        question: 'Duplicates',
        options: [' Node.js ', 'node.js'],
      }),
    ).toThrow(/Duplicate options/);

    expect(() =>
      createPollBodySchema.parse({
        question: 'Option too long',
        options: ['Ok', 'x'.repeat(101)],
      }),
    ).toThrow(/100/);

    expect(() =>
      createPollBodySchema.parse({
        question: 'Strict check',
        options: ['Yes', 'No'],
        status: 'active',
      }),
    ).toThrow();
  });

  it('validates draft poll edits including preserved option IDs, duplicates, and empty updates', () => {
    const id1 = new mongoose.Types.ObjectId().toString();
    const id2 = new mongoose.Types.ObjectId().toString();

    const validQuestionOnly = editPollBodySchema.parse({ question: '  Updated title? ' });
    expect(validQuestionOnly).toEqual({ question: 'Updated title?' });

    const validOptionsOnly = editPollBodySchema.parse({
      options: [{ id: id1.toUpperCase(), text: ' Option One ' }, { text: 'New Option Two' }],
    });
    expect(validOptionsOnly.options).toEqual([
      { id: id1, text: 'Option One' },
      { text: 'New Option Two' },
    ]);

    expect(() => editPollBodySchema.parse({})).toThrow(/Provide a question or options/);

    expect(() =>
      editPollBodySchema.parse({
        options: [
          { id: id1, text: 'Alpha' },
          { id: id1, text: 'Beta' },
        ],
      }),
    ).toThrow(/Duplicate option IDs/);

    expect(() =>
      editPollBodySchema.parse({
        options: [
          { id: 'not-an-object-id', text: 'Alpha' },
          { id: id2, text: 'Beta' },
        ],
      }),
    ).toThrow(/Invalid option ID/);

    expect(() =>
      editPollBodySchema.parse({
        options: [{ text: ' Same ' }, { text: 'same' }],
      }),
    ).toThrow(/Duplicate options/);
  });

  it('validates route params, bounded query filters, and signed/tampered pagination cursors', () => {
    const roomId = new mongoose.Types.ObjectId().toString();
    const pollId = new mongoose.Types.ObjectId().toString();

    expect(roomPollsParamsSchema.parse({ roomId })).toEqual({ roomId });
    expect(roomPollItemParamsSchema.parse({ roomId, pollId })).toEqual({ roomId, pollId });
    expect(() => roomPollsParamsSchema.parse({ roomId: 'bad-id' })).toThrow(/Invalid room ID/);
    expect(() => roomPollItemParamsSchema.parse({ roomId, pollId: 'bad-id' })).toThrow(
      /Invalid poll ID/,
    );

    const encodedCursor = encodePollCursor({ createdAtMs: 1_750_000_000_000, id: pollId });
    expect(decodePollCursor(encodedCursor)).toEqual({
      createdAtMs: 1_750_000_000_000,
      id: pollId,
    });
    expect(decodePollCursor('not-valid-base64')).toBeNull();
    expect(
      decodePollCursor(Buffer.from(JSON.stringify({ c: -1, i: pollId })).toString('base64url')),
    ).toBeNull();

    expect(listRoomPollsQuerySchema.parse({})).toEqual({
      limit: 20,
    });
    expect(
      listRoomPollsQuerySchema.parse({
        status: 'active',
        limit: '15',
        cursor: encodedCursor,
      }),
    ).toEqual({
      status: 'active',
      limit: 15,
      cursor: { createdAtMs: 1_750_000_000_000, id: pollId },
    });

    expect(() => listRoomPollsQuerySchema.parse({ status: 'archived' })).toThrow();
    expect(() => listRoomPollsQuerySchema.parse({ limit: '0' })).toThrow(/1 and 50/);
    expect(() => listRoomPollsQuerySchema.parse({ limit: '51' })).toThrow(/1 and 50/);
    expect(() => listRoomPollsQuerySchema.parse({ cursor: 'tampered' })).toThrow(
      /Invalid pagination cursor/,
    );
    expect(() => listRoomPollsQuerySchema.parse({ extra: 'nope' })).toThrow();
  });

  it('configures PollModel with expected collection name, constraints, and compound indexes', () => {
    expect(PollModel.collection.name).toBe('polls');
    const indexes = PollModel.schema.indexes();

    expect(
      indexes.some(
        ([fields]) => fields.roomId === 1 && fields.createdAt === -1 && fields._id === -1,
      ),
    ).toBe(true);
    expect(
      indexes.some(
        ([fields]) =>
          fields.roomId === 1 &&
          fields.status === 1 &&
          fields.createdAt === -1 &&
          fields._id === -1,
      ),
    ).toBe(true);

    const invalidCountDoc = new PollModel({
      roomId: new mongoose.Types.ObjectId(),
      createdBy: new mongoose.Types.ObjectId(),
      question: 'Valid question',
      options: [{ text: 'Only one option' }],
      status: 'draft',
    });
    expect(invalidCountDoc.validateSync()?.errors.options).toBeDefined();

    const tooManyDoc = new PollModel({
      roomId: new mongoose.Types.ObjectId(),
      createdBy: new mongoose.Types.ObjectId(),
      question: 'Valid question',
      options: Array.from({ length: 11 }, (_, idx) => ({ text: `Opt ${idx}` })),
      status: 'draft',
    });
    expect(tooManyDoc.validateSync()?.errors.options).toBeDefined();
  });
});
