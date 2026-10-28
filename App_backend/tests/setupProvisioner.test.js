const {
    buildSetupSql, buildSelfTestSql, buildSelfTestCleanupSql, hostsFor, SELFTEST_ID
} = require('../install/setup-provisioner');

const ok = { user: 'mff_provisioner_test', password: 'abc123XYZ+/=', hosts: ['127.0.0.1', 'localhost'] };

describe('setup-provisioner SQL builders', () => {
    test('hostsFor always covers 127.0.0.1 and localhost, plus a distinct DB_HOST, deduplicated', () => {
        expect(hostsFor('127.0.0.1')).toEqual(['127.0.0.1', 'localhost']);
        expect(hostsFor('db.example.org')).toEqual(['127.0.0.1', 'localhost', 'db.example.org']);
    });

    test('setup SQL defines a definer procedure that only grants on mff_module_<id> to the same-named user', () => {
        const sql = buildSetupSql(ok);
        expect(sql).toContain('SQL SECURITY DEFINER');
        expect(sql).toContain("NOT REGEXP '^mff_module_[a-z][a-z0-9_]*$'");
        expect(sql).toContain("TO `', p_db, '`@`");
        expect(sql).toContain('SIGNAL SQLSTATE');
    });

    test('setup SQL gives the account EXECUTE, wildcard ALL, and CREATE USER for every host - and no GRANT OPTION or *.* ALL', () => {
        const sql = buildSetupSql(ok);
        for (const h of ok.hosts) {
            expect(sql).toContain(`GRANT EXECUTE ON PROCEDURE \`mff_provisioning\`.\`grant_module_db\` TO 'mff_provisioner_test'@'${h}'`);
            expect(sql).toContain(`GRANT ALL PRIVILEGES ON \`mff\\_module\\_%\`.* TO 'mff_provisioner_test'@'${h}'`);
            expect(sql).toContain(`GRANT CREATE USER ON *.* TO 'mff_provisioner_test'@'${h}'`);
        }
        expect(sql).not.toMatch(/GRANT OPTION/);
        expect(sql).not.toMatch(/ALL PRIVILEGES ON \*\.\*/);
    });

    test('setup SQL never overwrites an existing account password (shared-server username collision safety)', () => {
        const sql = buildSetupSql(ok);
        expect(sql).toContain('CREATE USER IF NOT EXISTS');
        expect(sql).not.toMatch(/ALTER USER/);
    });

    test('rejects identifiers/passwords/hosts that could break out of the SQL', () => {
        expect(() => buildSetupSql({ ...ok, user: "x'; DROP" })).toThrow(/DB_PROVISION_USER/);
        expect(() => buildSetupSql({ ...ok, user: '' })).toThrow(/DB_PROVISION_USER/);
        expect(() => buildSetupSql({ ...ok, password: "pw'oops" })).toThrow(/DB_PROVISION_PASSWORD/);
        expect(() => buildSetupSql({ ...ok, password: 'back\\slash' })).toThrow(/DB_PROVISION_PASSWORD/);
        expect(() => buildSetupSql({ ...ok, password: '' })).toThrow(/DB_PROVISION_PASSWORD/);
        expect(() => buildSetupSql({ ...ok, hosts: ["h'ost"] })).toThrow(/Invalid host/);
    });

    test('self-test uses a name the procedure accepts, and is fully cleaned up', () => {
        expect(SELFTEST_ID).toMatch(/^mff_module_[a-z][a-z0-9_]*$/);
        const sql = buildSelfTestSql('127.0.0.1', 'abc123');
        expect(sql).toContain(`CALL \`mff_provisioning\`.\`grant_module_db\`('${SELFTEST_ID}', '127.0.0.1')`);
        const cleanup = buildSelfTestCleanupSql('127.0.0.1');
        expect(cleanup).toContain(`DROP DATABASE IF EXISTS \`${SELFTEST_ID}\``);
        expect(cleanup).toContain(`DROP USER IF EXISTS '${SELFTEST_ID}'@'127.0.0.1'`);
        expect(() => buildSelfTestSql("bad'host", 'abc')).toThrow(/Invalid host/);
        expect(() => buildSelfTestSql('127.0.0.1', "no'pe")).toThrow(/self-test password/);
    });
});
