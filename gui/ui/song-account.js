// Who we are at the song site. Its bot knows guests, members and administrators;
// an administrator also decides here what guests may do.
import { S, act, h, ic } from "./core.js";
import { card, fail, group, hint, line, openDialog, toast, toggle } from "./overlay.js";

const GUESTS = [["addToQueue", "加进队列"], ["playNext", "插到下一首"], ["playNow", "马上放一首"], ["skip", "切到下一首"], ["transport", "暂停、拖进度、调音量"], ["removeClear", "去掉歌、清空队列"], ["playMode", "换播放顺序"], ["playCollection", "放整张歌单、专辑"], ["uploadLocalAudio", "上传自己的音频"]];
const BOT = [["avatarEnabled", "头像换成封面"], ["nicknameEnabled", "名字换成歌名"], ["descriptionEnabled", "简介里写正在放的歌"], ["awayStatusEnabled", "没在放歌时显示离开"], ["channelDescEnabled", "频道描述里写正在放的歌"], ["nowPlayingMsgEnabled", "切歌时在频道里发消息"]];
const ROLES = { admin: "管理员", member: "成员", guest: "访客" };
export const roleName = (user) => ROLES[user?.role] ?? "访客";

export function openAccount() {
  const body = h("div", { class: "song-lists" });
  const dialog = openDialog({ title: "点歌站账号", width: 480, height: 700, cls: "tall", body: [body] });
  draw();

  function draw() {
    const { user } = S.state.songs;
    if (!user.role || user.role === "guest") return void body.replaceChildren(signIn(), about());
    const rules = h("div", { class: "song-lists" });
    body.replaceChildren(
      card(line({ left: h("span", { class: "login-mark small" }, ic(user.role === "admin" ? "crown-simple:fill" : "user:fill", 22)), text: user.name, sub: roleName(user) }),
        line({ text: "退出账号", sub: "换回访客", danger: true, onclick: async () => { try { S.state.songs.user = (await act("songs-sign-out")).user; draw(); } catch (error) { fail(error); } } })),
      rules, user.role === "admin" ? hint("加人、改密码、登录网易云这些，在机器人自己的网页后台里：设置 → 用户与权限。") : "");
    if (user.role === "admin") loadRules(rules);
  }

  async function loadRules(host) {
    try {
      const { guests, pauseWhenEmpty, profile } = await act("songs-rules");
      const switches = (part, names, values) => names.filter(([key]) => key in values).map(([key, text]) => line({ text, right: toggle(values[key], text, (on) => act("songs-rule", { part, key, on }).catch((error) => { fail(error); draw(); })) }));
      const forGuests = switches("guests", GUESTS, guests);
      const forBot = [line({ text: "频道里没人时暂停", right: toggle(pauseWhenEmpty, "频道里没人时暂停", (on) => act("songs-rule", { part: "pauseWhenEmpty", on }).catch((error) => { fail(error); draw(); })) }), ...switches("profile", BOT, profile)];
      host.replaceChildren(...[forGuests.length ? group("没登录的人能做什么", card(...forGuests)) : null, group("机器人", card(...forBot))].filter(Boolean));
    } catch (error) { host.replaceChildren(h("p", { class: "empty" }, error.message)); }
  }

  function signIn() {
    const name = h("input", { class: "text-input", placeholder: "用户名", autocomplete: "username", autocapitalize: "off", spellcheck: "false", "aria-label": "用户名" });
    const password = h("input", { class: "text-input", type: "password", placeholder: "密码", autocomplete: "current-password", "aria-label": "密码" });
    const wrong = h("p", { class: "song-wrong", role: "alert" });
    const go = h("button", { type: "submit", class: "pill primary wide" }, "登录");
    return h("form", { class: "card song-sign", onsubmit: async (e) => {
      e.preventDefault();
      go.disabled = true;
      wrong.textContent = "";
      try {
        const { user } = await act("songs-sign-in", { name: name.value, password: password.value });
        password.value = "";
        toast(`登录好了，${roleName(user)} ${user.name}`, { icon: "check:bold" });
        S.state.songs.user = user;
        if (!dialog.closed) draw();
      } catch (error) { wrong.textContent = error.message; } finally { go.disabled = false; }
    } }, name, password, wrong, go, hint("密码不存，只记住登录。", "center"));
  }

  function about() { return h("div", { class: "song-lists" },
    group("管理员是谁", hint("第一次装机器人时，在它的网页后台建的那个用户名和密码，就是管理员。一直没登录的话，你现在是访客。")),
    group("登录以后", hint("上一首和跳到队列里某一首直接切，不用绕。还能决定没登录的人能做什么，比如不让人清空队列。")),
    group("密码忘了", hint("让另一个管理员在后台的 设置 → 用户与权限 里重置。只有一个管理员的话，要在运行机器人的电脑上处理，先别删它的 data 文件夹。"))); }
}
