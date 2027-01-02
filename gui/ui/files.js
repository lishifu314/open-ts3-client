// Files of one channel: browse, look at, upload, save, folders.
import { S, act, bytes, channelById, dayLabel, h, ic, iconButton } from "./core.js";
import { ask, attempt, fail, openDialog, openMenu, raiseToasts } from "./overlay.js";
import { fileHref, fileLook, fileToKeep, viewFile } from "./bbcode.js";
import { onPhone, saveFile } from "./file-view.js";

const auth = (channelID) => ({ channelID, password: S.local.passwords.get(channelID) });

/** Upload one file; asks before replacing. Returns its name, or null when cancelled. */
export async function uploadTo(channelID, folder, file) {
  const name = file.name.replace(/[\\/\u0000-\u001f]/g, "_");
  if (!file.size) throw new Error("文件是空的");
  const url = (overwrite) => `${fileHref(channelID, `${folder.replace(/\/+$/, "")}/${name}`)}${overwrite ? "&overwrite=1" : ""}`;
  const put = (overwrite) => new Promise((resolve, reject) => {
    const note = document.createElement("div");
    note.className = "toast glass";
    note.append(ic("upload-simple", 20), h("span", {}, `正在上传 ${name}`), h("progress", { max: 1, value: 0 }));
    raiseToasts().append(note);
    const xhr = new XMLHttpRequest(); // fetch() does not report upload progress
    xhr.open("POST", url(overwrite));
    xhr.upload.onprogress = (e) => { note.querySelector("progress").value = e.loaded / e.total; };
    xhr.onloadend = () => {
      note.remove();
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* no answer */ }
      if (data.ok) resolve(name);
      else reject(new Error(data.error || "上传中断了"));
    };
    xhr.send(file);
  });
  try {
    return await put(false);
  } catch (error) {
    if (!/同名文件/.test(error.message)) throw error;
    return (await ask({ title: "已经有同名文件", text: `要用新的 ${name} 替换吗？`, ok: "替换" })) ? put(true) : null;
  }
}

export function openFiles(channelID) {
  const channel = channelById(channelID);
  if (!channel) return;
  let path = "/";
  let fresh = ""; // TeamSpeak 6 keeps a folder only once a file is in it
  const list = h("section", { class: "card files" });
  const crumbs = h("nav", { class: "crumbs", "aria-label": "文件夹" });
  const picker = h("input", { type: "file", multiple: true, hidden: true, onchange: async () => {
    for (const file of picker.files) await attempt(() => uploadTo(channelID, path, file))();
    picker.value = "";
    load();
  } });

  async function load() {
    const parts = path.split("/").filter(Boolean);
    crumbs.replaceChildren(h("button", { onclick: () => go("/") }, channel.name), ...parts.flatMap((part, i) => [ic("caret-right:bold", 12), h("button", { onclick: () => go(`/${parts.slice(0, i + 1).join("/")}`) }, part)]));
    dialog.setError("");
    try {
      const { files } = await act("files", { ...auth(channelID), path });
      list.replaceChildren(...(files.length ? files.map(row) : [h("p", { class: "empty" }, path === fresh ? "传一个文件进来，这个文件夹才会留下" : "这里还没有文件")]));
    } catch (error) {
      list.replaceChildren(h("p", { class: "empty" }, "打不开"));
      dialog.setError(error.message);
    }
  }
  const go = (to) => { path = to; load(); };
  const join = (name) => `${path === "/" ? "" : path}/${name}`;

  function row(file) {
    const full = join(file.name);
    const [icon, color] = fileLook(file.name, file.folder);
    const whole = { name: file.name, channel: channelID, path: full, size: file.size, date: file.ts ?? "" };
    const more = (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      openMenu([
        file.folder ? null : { icon: "download-simple", text: onPhone() ? "存到手机" : "保存", run: () => saveFile(fileToKeep(whole)) },
        { icon: "pencil-simple", text: "改名", run: async () => {
          const to = await ask({ title: "改名", ok: "改名", input: { value: file.name, max: 200 } });
          if (to && to.trim() && to !== file.name) { await attempt(() => act("file-rename", { ...auth(channelID), path: full, to: join(to.trim()) }))(); load(); }
        } },
        { icon: "trash", text: "删除", danger: true, run: async () => {
          if (!await ask({ title: `删除 ${file.name}？`, text: file.folder ? "文件夹里的东西会一起删掉，不能恢复。" : "删掉就不能恢复了。", ok: "删除", danger: true })) return;
          await attempt(() => act("file-delete", { ...auth(channelID), path: full }))();
          load();
        } },
      ], { x: r.right - 200, y: r.bottom + 4 });
    };
    return h("div", { class: "line" },
      h("button", { class: "line-main", onclick: () => (file.folder ? go(full) : viewFile(whole)) },
        h("span", { class: "tile", vars: { "--s": "40px" }, dataset: { color } }, ic(`${icon}:fill`, 22)),
        h("span", { class: "line-text" }, h("b", {}, file.name), h("small", {}, [file.folder ? "文件夹" : bytes(file.size), file.ts ? dayLabel(file.ts) : ""].filter(Boolean).join("，")))),
      iconButton("dots-three-vertical", `${file.name}的菜单`, more, { class: "plain" }));
  }

  const dialog = openDialog({
    title: "频道文件", width: 600, height: 620, cls: "tall",
    body: [crumbs, list, picker],
    foot: [
      h("button", { class: "pill", onclick: async () => {
        const name = await ask({ title: "新建文件夹", ok: "新建", input: { placeholder: "文件夹名字", max: 100 } });
        if (!name || !name.trim()) return;
        const full = join(name.trim());
        try {
          if ((await act("file-folder", { ...auth(channelID), path: full })).later) { fresh = full; go(full); } else load();
        } catch (error) { fail(error); }
      } }, ic("folder-simple-plus", 20), "新建文件夹"),
      h("button", { class: "pill primary", onclick: () => picker.click() }, ic("upload-simple", 20), "上传文件"),
    ],
  });
  load();
}
