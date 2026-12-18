// What a save of a Windows computer says: only "applied" when everyone is done; otherwise who is blocked, failed or
// waiting is named, each with the reason. Used by the page's save and by coreApi.windowsComputers.apply.
const NOT_DONE = [['blocked', 'Blocked'], ['failed', 'Failed'], ['waiting', 'Waiting']];

function windowsMessage(notDone) {
    const parts = NOT_DONE.map(([state, word]) => {
        const who = (notDone || []).filter((p) => p.state === state);
        return who.length ? `${word}: ${who.map((p) => `${p.name} (${String(p.reason || '').replace(/\.$/, '')})`).join('; ')}.` : '';
    }).filter(Boolean);
    return parts.length ? `Saved, but not everyone is done. ${parts.join(' ')}` : 'Saved and applied.';
}

module.exports = { windowsMessage };
