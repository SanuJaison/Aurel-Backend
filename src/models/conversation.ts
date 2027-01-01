import { Schema, model } from 'mongoose'
import { newId } from './index'

const message = new Schema(
  {
    from: { type: String, enum: ['user', 'admin'], required: true },
    body: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { _id: false },
)

// Every recipient has a private conversation, including for announcements.
const conversation = new Schema(
  {
    _id: { type: String, default: newId },
    userId: { type: String, required: true },
    kind: { type: String, enum: ['feedback', 'problem', 'notification'], required: true },
    subject: { type: String, required: true },
    allowReplies: { type: Boolean, required: true },
    messages: { type: [message], required: true },
    count: { type: Number, default: 1 },
    userUnread: { type: Boolean, default: false },
    adminUnread: { type: Boolean, default: false },
    batch: String,
  },
  { timestamps: true, versionKey: false },
)
conversation.index({ userId: 1, updatedAt: -1 })
conversation.index({ userId: 1, userUnread: 1 })
conversation.index({ adminUnread: 1, updatedAt: -1 })
conversation.index({ updatedAt: -1 })
conversation.index(
  { batch: 1, userId: 1 },
  { unique: true, partialFilterExpression: { batch: { $exists: true } } },
)
export const Conversations = model('AurelConversation', conversation)
