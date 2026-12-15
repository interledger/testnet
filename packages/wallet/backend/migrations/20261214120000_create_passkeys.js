/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = function (knex) {
  return knex.schema.createTable('passkeys', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'))

    table.uuid('userId').notNullable()
    table.foreign('userId').references('users.id').onDelete('CASCADE')

    table.text('credentialId').notNullable().unique()
    table.text('publicKey').notNullable()
    table.bigInteger('counter').notNullable().defaultTo(0)
    table.jsonb('transports')
    table.string('nickname').notNullable()

    table.timestamp('createdAt').notNullable()
    table.timestamp('updatedAt').notNullable()

    table.index('userId')
  })
}

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = function (knex) {
  return knex.schema.dropTableIfExists('passkeys')
}
