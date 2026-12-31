// Which conversation is open, and who is in it: shared by the messages, the
// search in them and the input below.
import { S, clientByUid, hereId, isPhone, noteOf, people, peopleIn, selfId } from "./core.js";

export const privateMode = () => S.local.page === "private";
export const conversation = () => (S.state.conversations ?? []).find((c) => c.uid === S.local.peer);
/** Names the open conversation, for what is kept for each. */
export const talkKey = () => `${S.state.server.uid} ${privateMode() ? `p:${S.local.peer}` : `c:${hereId()}`}`;
export const messages = () => (privateMode() ? conversation()?.messages : S.state.chat) ?? [];
/** On screen now, so that new messages count as read. */
export const chatVisible = () => ["channels", "private"].includes(S.local.page) && (!isPhone() || S.local.chatOpen) && !document.hidden;

export const myName = () => S.state.self?.nickname ?? "";
const peerNick = () => clientByUid(S.local.peer)?.nickname ?? conversation()?.name ?? S.state.contacts[S.local.peer]?.name ?? S.local.peerName;
export const peerName = () => noteOf(S.local.peer) || peerNick();
/** Who wrote a message of the open conversation. Private ones do not say it. */
export const writerOf = (m) => m.from || (m.self ? myName() : peerNick());

/** Who can be called: only the people of our channel get the message. */
export const callable = () => peopleIn(hereId()).filter((c) => c.id !== selfId());

let namesOf = null; // the state that `names` was made from
let names = [];
/** Every nickname that may be called in a message: who is online, and who wrote here before. */
export function allNames() {
  if (namesOf !== S.state) {
    namesOf = S.state;
    names = [...new Set([...people().map((c) => c.nickname), ...(S.state.chat ?? []).map((m) => m.from)])].filter(Boolean);
  }
  return names;
}
