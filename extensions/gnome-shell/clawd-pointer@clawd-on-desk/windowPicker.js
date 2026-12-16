// Chooses the window Clawd asked to bring to the front. Pure: it only sees
// {pid, title, wmClass, userTime} and knows nothing about the shell.

const MAX_LIST = 32;

const strings = list => (Array.isArray(list) ? list : [])
    .filter(v => typeof v === 'string' && v.length > 0).slice(0, MAX_LIST);

export function normalizeRequest(raw) {
    const request = raw && typeof raw === 'object' ? raw : {};
    return {
        pids: (Array.isArray(request.pids) ? request.pids : [])
            .filter(pid => Number.isInteger(pid) && pid > 1).slice(0, MAX_LIST),
        titles: strings(request.titles),
        classes: strings(request.classes).map(name => name.toLowerCase()),
    };
}

// An editor has one process for all its windows, so the title tells them
// apart: "file - folder - Visual Studio Code". A whole segment beats a mere
// mention, and the first name asked for beats the next ones.
function pickByTitle(windows, titles) {
    for (const name of titles) {
        const segment = windows.filter(w => (w.title || '').split(/\s+[-–—|]\s+/).includes(name));
        if (segment.length)
            return newest(segment);
    }
    for (const name of titles) {
        const mention = windows.filter(w => (w.title || '').includes(name));
        if (mention.length)
            return newest(mention);
    }
    return null;
}

function newest(windows) {
    return windows.reduce((best, w) => ((w.userTime || 0) > (best.userTime || 0) ? w : best));
}

export function pickWindow(windows, raw) {
    const {pids, titles, classes} = normalizeRequest(raw);
    for (const pid of pids) {
        const own = windows.filter(w => w.pid === pid);
        if (own.length)
            return pickByTitle(own, titles) || newest(own);
    }
    const sameApp = windows.filter(w => classes.includes((w.wmClass || '').toLowerCase()));
    return sameApp.length ? pickByTitle(sameApp, titles) || newest(sameApp) : null;
}
