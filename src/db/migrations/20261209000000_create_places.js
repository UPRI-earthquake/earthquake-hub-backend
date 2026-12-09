exports.up = async (knex) => {
  await knex.schema.createTable('places', (table) => {
    table.string('id', 15).primary();
    table.string('psgc_id', 15).notNullable();
    table.string('psgc_code', 15).notNullable();
    table.string('name', 100).notNullable();
    table.string('alt_name', 100).nullable();
    table.specificType('scope', 'varchar').notNullable();
    table.string('muncity_id', 15).references('id').inTable('places');
    table.string('province_id', 15).references('id').inTable('places');
    table.string('region_id', 15).references('id').inTable('places');
    table.string('source', 50);
    table.json('geometry');
    table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.check("scope IN ('barangay', 'district', 'muncity', 'province', 'region')", [], 'places_scope_valid');
  });

  await knex.raw(`
    CREATE TRIGGER places_set_updated_at BEFORE UPDATE ON places
      FOR EACH ROW EXECUTE FUNCTION set_updated_at()
  `);
};

exports.down = (knex) => knex.schema.dropTable('places');
