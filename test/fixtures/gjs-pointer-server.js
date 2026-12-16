// Runs the extension's real PointerServer outside GNOME Shell with a fake
// pointer: x counts up on every read, unless "still" is the third argument.
// Asked to raise a window, it succeeds for pid 42 and throws for pid 13.
import GLib from 'gi://GLib';
import {PointerServer} from '../../extensions/gnome-shell/clawd-pointer@clawd-on-desk/pointerServer.js';
import {exit, programArgs} from 'system';

const [socketPath, reportPath, mode] = programArgs;
let reads = 0;
const server = new PointerServer({
    socketPath,
    pollMs: 10,
    version: mode === 'versioned' ? 3 : undefined,
    readPointer: () => {
        reads += 1;
        GLib.file_set_contents(reportPath, String(reads));
        return mode === 'moving' ? [reads, 5, 0] : [7, 9, 1];
    },
    raiseWindow: ({pids}) => {
        if (pids.includes(13))
            throw new Error('unlucky');
        return pids.includes(42);
    },
});
server.start();
print('ready');
const loop = new GLib.MainLoop(null, false);
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 15, () => {
    server.stop();
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
exit(0);
