// What the screen share can show: the list for the dialog in gui/ui/share.js,
// and the answer to getDisplayMedia() with the one that was picked there.
import { desktopCapturer } from "electron";

const THUMBNAIL = { width: 380, height: 214 };

export class ScreenSource {
  constructor({ skip = () => [] } = {}) {
    this.skip = skip; // media source ids that are never offered, such as the overlay
    this.found = new Map();
    this.picked = null;
  }

  async list() {
    const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: THUMBNAIL, fetchWindowIcons: true });
    const hidden = new Set(this.skip());
    this.found = new Map(sources.filter((s) => !hidden.has(s.id)).map((s) => [s.id, s]));
    const screens = [...this.found.keys()].filter((id) => id.startsWith("screen:"));
    return [...this.found.values()].map((s) => {
      const screen = s.id.startsWith("screen:");
      return {
        id: s.id,
        kind: screen ? "screen" : "window",
        name: screen ? (screens.length > 1 ? `屏幕 ${screens.indexOf(s.id) + 1}` : "整个屏幕") : s.name,
        thumbnail: s.thumbnail.isEmpty() ? "" : s.thumbnail.toDataURL(),
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : "",
      };
    });
  }

  pick(id, audio) {
    const source = this.found.get(id);
    this.picked = source ? { video: { id: source.id, name: source.name }, audio: Boolean(audio) } : null;
  }

  /** For session.setDisplayMediaRequestHandler: one pick serves one request. */
  answer(request, callback) {
    const { picked } = this;
    this.picked = null;
    if (!picked) return callback({});
    callback({ video: picked.video, ...(picked.audio && request.audioRequested ? { audio: "loopback" } : {}) });
  }
}
