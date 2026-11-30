// A developer's account is changed only by a developer. Whoever may set how an account signs in (its password, its
// account type, which clears the password and two-factor sign-in, or its e-mail address, which receives reset links and
// sign-in codes), switch it off or remove it can take it over - so an administrator may do none of it to a developer.
// Every route under /users/:id that changes an account uses this guard (tests/accountSecurity.test.js checks the list).
const DEVELOPER_ONLY = 'Only a developer can change a developer account.';

const isDeveloper = (user) => ((user && user.roles) || []).includes('developer');

async function isDeveloperAccount(conn, userId) {
    const rows = await conn.query(
        'SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id WHERE ur.user_id = ?', [userId]);
    return rows.some((r) => r.role === 'developer');
}

// After authentication, on a route with ":id". The id must be plain digits, so that the account checked here is the one
// the route then changes, however the route reads it. A check that cannot be made refuses.
const guardDeveloperAccount = (pool) => async function guardDeveloper(req, res, next) {
    if (!/^[0-9]{1,15}$/.test(String(req.params.id))) {
        return res.status(400).json({ success: false, message: 'Invalid user id' });
    }
    if (isDeveloper(req.user)) return next();
    let conn;
    let protectedAccount;
    try {
        conn = await pool.getConnection();
        protectedAccount = await isDeveloperAccount(conn, Number(req.params.id));
    } catch (err) {
        console.error(`Could not check whether account ${req.params.id} is a developer account:`, err.message);
        return res.status(500).json({ success: false, message: 'The account could not be checked. Nothing was changed.' });
    } finally {
        if (conn) conn.release();
    }
    if (protectedAccount) return res.status(403).json({ success: false, message: DEVELOPER_ONLY });
    return next();
};

module.exports = { DEVELOPER_ONLY, isDeveloper, isDeveloperAccount, guardDeveloperAccount };
