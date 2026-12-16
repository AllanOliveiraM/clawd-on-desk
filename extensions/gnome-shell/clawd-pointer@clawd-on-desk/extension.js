import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PointerServer} from './pointerServer.js';
import {pickWindow} from './windowPicker.js';

// Only windows a person could pick in the overview.
function listWindows() {
    return global.get_window_actors()
        .map(actor => actor.meta_window)
        .filter(w => w && w.get_window_type() === Meta.WindowType.NORMAL && !w.is_skip_taskbar())
        .map(w => ({
            window: w,
            pid: w.get_pid(),
            title: w.get_title(),
            wmClass: w.get_wm_class(),
            userTime: w.get_user_time(),
        }));
}

export default class ClawdPointerExtension extends Extension {
    enable() {
        this._server = new PointerServer({
            version: this.metadata['clawd-version'],
            socketPath: GLib.build_filenamev([GLib.get_user_runtime_dir(), 'clawd-pointer.sock']),
            readPointer: () => {
                const [x, y, mods] = global.get_pointer();
                return [x, y, (mods & Clutter.ModifierType.SHIFT_MASK) !== 0];
            },
            raiseWindow: request => {
                const picked = pickWindow(listWindows(), request);
                if (!picked)
                    return false;
                Main.activateWindow(picked.window);
                return true;
            },
        });
        this._server.start();
    }

    disable() {
        this._server?.stop();
        this._server = null;
    }
}
