import { model, Schema } from 'mongoose'

// A receipt contains no journal content. It lives as long as the account so
// an old device can safely retry even after the created record was deleted.
const receipt = new Schema(
  {
    _id: { type: String, required: true },
    userId: { type: String, required: true, index: true },
    cancelled: { type: Boolean, default: false },
  },
  { versionKey: false },
)
export const Receipts = model('AurelSyncReceipt', receipt)
