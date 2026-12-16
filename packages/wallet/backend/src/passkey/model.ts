import { Model, type Pojo } from 'objection'
import { BaseModel } from '@shared/backend'
import { User } from '@/user/model'

export class Passkey extends BaseModel {
  static tableName = 'passkeys'
  // Without this, pg sends the array as a Postgres array literal, not JSON.
  static jsonAttributes = ['transports']

  public readonly userId!: string
  /** base64url credential id */
  public readonly credentialId!: string
  /** base64url COSE public key */
  public readonly publicKey!: string
  public counter!: number
  public transports?: string[] | null
  public nickname!: string

  // `counter` is a bigint column (the WebAuthn counter is a uint32) and the
  // shared knex config parses INT8 as BigInt; a uint32 is safe as a number.
  $parseDatabaseJson(json: Pojo): Pojo {
    json = super.$parseDatabaseJson(json)
    if (json.counter !== undefined && json.counter !== null) {
      json.counter = Number(json.counter)
    }
    return json
  }

  static relationMappings = () => ({
    user: {
      relation: Model.BelongsToOneRelation,
      modelClass: User,
      join: { from: 'passkeys.userId', to: 'users.id' }
    }
  })
}
