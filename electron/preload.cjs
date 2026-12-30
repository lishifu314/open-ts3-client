// Minimal, sandbox-safe preload. The UI works entirely over the local HTTP
// API; this only exposes read-only app info and nothing that grants the page
// Node or filesystem access.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  isElectron: true,
  // The window has no frame of its own: the page leaves room for the buttons.
  titleBar: true,
  async info() {
    try { return await ipcRenderer.invoke("app:info"); }
    catch { return { version: "", platform: "" }; }
  },
  // System-wide mute key; false when it cannot be used or is already taken.
  setGlobalMute: (name) => ipcRenderer.invoke("mute-key:set", String(name ?? "")),
  // Keys for the sound board, { sound: key }; answers with the sounds whose key is taken.
  setSoundKeys: (keys) => ipcRenderer.invoke("sound-keys:set", { ...keys }),
  // Size of the interface and the colour behind the window's own buttons.
  setLook: ({ base, scale }) => ipcRenderer.send("window:look", { base: String(base), scale: Number(scale) }),
  focus: () => ipcRenderer.send("window:focus"),
  // Starts the downloaded installer and ends the program; answers with what went wrong, or "".
  installUpdate: () => ipcRenderer.invoke("update:install"),
  // Screen share: pick a source here, then getDisplayMedia() gets exactly that one.
  share: {
    sources: () => ipcRenderer.invoke("share:sources"),
    pick: (id, audio) => ipcRenderer.invoke("share:pick", String(id), Boolean(audio)),
  },
  // Song-request site: the page only says where it goes. The main process owns
  // the view and takes the address from the saved settings.
  music: {
    show: ({ x, y, width, height }) => ipcRenderer.send("music:show", { x, y, width, height }),
    hide: () => ipcRenderer.send("music:hide"),
    reload: () => ipcRenderer.send("music:reload"),
    onStatus: (callback) => { ipcRenderer.on("music:status", (_event, status) => callback(status)); },
  },
});
