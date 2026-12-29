// Run with the local Auth (9098) and Firestore (8189) emulators, project demo-local.
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase/app";
import { initializeAuth, connectAuthEmulator, signInAnonymously, inMemoryPersistence } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore, doc, setDoc, updateDoc, getDocFromServer,
  deleteField, getDocs, collection, serverTimestamp, setLogLevel } from "firebase/firestore";
import { test } from "node:test";

test("guest admission and isolation", { skip: process.env.TEST_FIREBASE !== "1" }, async t => {
  setLogLevel("silent");
  const id = crypto.randomUUID();
  async function guest(login = true) {
    const app = initializeApp({projectId:"demo-local",apiKey:"demo-key"}, crypto.randomUUID());
    t.after(() => deleteApp(app));
    const auth = initializeAuth(app, { persistence: inMemoryPersistence });
    connectAuthEmulator(auth, "http://127.0.0.1:9098", {disableWarnings:true});
    const db = getFirestore(app);
    connectFirestoreEmulator(db,"127.0.0.1",8189);
    const uid = login ? (await signInAnonymously(auth)).user.uid : null;
    const room = doc(db, "rooms", id);
    const member = { session:crypto.randomUUID(), displayName:"Tamu", lastSeenAt:serverTimestamp(),
      micEnabled:true, camEnabled:true, sharingScreen:false, sharingScreenAudio:false };
    return { room, uid, member, join: () => updateDoc(room, { changed:uid, ["members."+uid]:member }) };
  }
  const denied = promise => assert.rejects(promise, {code:"permission-denied"});
  const clients = await Promise.all(Array.from({length:10}, () => guest()));
  const [host, other] = clients;
  await setDoc(host.room,{createdAt:serverTimestamp(), changed:host.uid, members:{[host.uid]:host.member}});
  await denied(getDocFromServer((await guest(false)).room));
  await denied(getDocs(host.room.parent));
  for (const c of clients.slice(1,8)) await c.join();
  const race = await Promise.allSettled(clients.slice(8).map(c=>c.join()));
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  const extra = clients[8 + race.findIndex(r=>r.status==="rejected")];
  await denied(extra.join());
  await denied(updateDoc(extra.room,{changed:host.uid,["members."+host.uid]:deleteField()}));
  await denied(updateDoc(other.room,{changed:host.uid,["members."+host.uid+".displayName"]:"spoof"}));
  await denied(updateDoc(extra.room,{changed:extra.uid,["members."+host.uid]:deleteField(),["members."+extra.uid]:extra.member}));
  await denied(setDoc(doc(extra.room,"peers",extra.uid),extra.member));
  assert.equal(Object.keys((await getDocFromServer(host.room)).data().members).length,9);
  const link = c => doc(c.room,"links",host.uid,"to",other.uid,"sessions",host.member.session+"_"+other.member.session);
  await setDoc(link(host),{offer:{type:"offer"}});
  await updateDoc(link(other),{answer:{type:"answer"}});
  await denied(getDocFromServer(link(clients[2])));
  await denied(setDoc(link(extra),{offer:{}}));
  await updateDoc(other.room,{changed:other.uid,["members."+other.uid]:deleteField()});
  await denied(getDocFromServer(link(other)));
  await extra.join();
  assert.equal(Object.keys((await getDocFromServer(host.room)).data().members).length,9);
});

