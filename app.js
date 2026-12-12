
<escape>// Bingo app.js
// Version: v18.4
// Host refresh keeps previously joined players visible as online until reconnect or recovery expiry.
(() => {
  const KEY = "BINGO_V17_STATE";
  const RECOVERY_MS = 15 * 60 * 1000;
  const CLOSE_GRACE_MS = 30 * 1000;
  const HOST_PWD = "1111";
  const $ = (id) => document.getElementById(id);

  const state = {
    role: null, roomId: "", name: "", maxNum: 50, size: 5, targetLines: 1,
    drawn: [], exhausted: false, guests: {},
    guestClients: {},
    cards: [],
    nearNotified: false
  };

  let peer = null, conns = [], hostConn = null, guestClientId = null, lastY = 0, toastT = null;
  let hostRetryTimer = null, guestRetryTimer = null, drawing = false;
  let heartbeatTimer = null, hostCleanupTimer = null, guestTabId = null;

  const toast = (msg) => {
    $("toast").textContent = msg;
    $("toast").classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => $("toast").classList.remove("show"), 2600);
  };

  const recoveryKey = (roomId) => `BINGO_RECOVERY_${roomId}`;
  const clientKey = (roomId) => `BINGO_CLIENT_ID_${roomId}`;
  const save = () => {
    if (!state.role || !state.roomId) return;
    sessionStorage.setItem(KEY, JSON.stringify(state));
    if (state.role === "guest") {
      localStorage.setItem(recoveryKey(state.roomId), JSON.stringify({
        state, expiresAt: Date.now() + RECOVERY_MS
      }));
      localStorage.setItem("BINGO_LAST_RECOVERY", recoveryKey(state.roomId));
    }
  };

  const goHome = (msg) => {
    if (state.role === "guest" && hostConn?.open && guestClientId) {
      hostConn.send({ type: "LEAVE", clientId: guestClientId });
    }
    sessionStorage.removeItem(KEY);
    if (state.role === "guest" && state.roomId) {
      localStorage.removeItem(recoveryKey(state.roomId));
      localStorage.removeItem(clientKey(state.roomId));
      if (localStorage.getItem("BINGO_LAST_RECOVERY") === recoveryKey(state.roomId)) localStorage.removeItem("BINGO_LAST_RECOVERY");
    }
    clearTimeout(hostRetryTimer); hostRetryTimer = null;
    clearTimeout(guestRetryTimer); guestRetryTimer = null;
    clearInterval(heartbeatTimer); heartbeatTimer = null;
    clearInterval(hostCleanupTimer); hostCleanupTimer = null;
    if (peer) { try { peer.destroy(); } catch {} peer = null; }
    conns = []; hostConn = null;
    Object.assign(state, { role: null, roomId: "", drawn: [], exhausted: false, guests: {}, cards: [], nearNotified: false });
    $("gameView").classList.add("hidden");
    $("lobbyView").classList.remove("hidden");
    $("winModal").classList.remove("open");
    $("confirmModal").classList.remove("open");
    if (msg) toast(msg);
  };

  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    $("topBar").classList.toggle("hide-bar", y > lastY && y > 40);
    lastY = y;
  }, { passive: true });

  $("fsBtn").onclick = async () => {
    const doc = document, el = doc.documentElement;
    const isFs = doc.fullscreenElement || doc.webkitFullscreenElement;
    try {
      if (!isFs) {
        await (el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.());
        $("fsBtn").textContent = "離開全螢幕";
      } else {
        await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.());
        $("fsBtn").textContent = "全螢幕";
      }
    } catch { toast("此瀏覽器限制網頁全螢幕，建議「加入主畫面」開啟"); }
  };

  const makeDeck = (ownerNames) => {
    state.cards = ownerNames.map((owner) => {
      const pool = Array.from({ length: state.maxNum }, (_, i) => i + 1);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      return { owner, nums: pool.slice(0, state.size * state.size), marked: [], winCells: [], won: false };
    });
    state.nearNotified = false;
  };

  const getLines = (n) => {
    const lines = [];
    for (let i = 0; i < n; i++) {
      lines.push(Array.from({ length: n }, (_, c) => i * n + c));
      lines.push(Array.from({ length: n }, (_, r) => r * n + i));
    }
    lines.push(Array.from({ length: n }, (_, i) => i * n + i));
    lines.push(Array.from({ length: n }, (_, i) => i * n + (n - 1 - i)));
    return lines;
  };

  const evalCard = (card, indexSet) => {
    const lines = getLines(state.size), winSet = new Set();
    let complete = 0, near = false;
    lines.forEach((line) => {
      const hit = line.filter((i) => indexSet.has(i)).length;
      if (hit === state.size) { complete++; line.forEach((i) => winSet.add(i)); }
      else if (hit === state.size - 1) near = true;
    });
    return { complete, near, winSet };
  };

  const renderChips = (box, list) => {
    const show = [...list].reverse();
    box.innerHTML = show.length ? "" : `<span class="muted">尚未開出</span>`;
    show.forEach((n, i) => {
      const s = document.createElement("span");
      s.className = "chip" + (i === 0 ? " first" : "");
      s.textContent = n;
      box.appendChild(s);
    });
  };

  const allFriendNames = () => Object.values(state.guests).flat();

  const renderHostStats = () => {
    const names = allFriendNames();
    $("friendCount").textContent = names.length;
    $("chipPool").textContent = names.length * 100;
    $("onlineList").innerHTML = names.length
      ? names.map((n) => { const tag = document.createElement("span"); tag.className = "tag"; tag.textContent = n; return tag.outerHTML; }).join("")
      : `<span class="muted">尚無朋友加入</span>`;
  };

  const sendNotice = (payload) => {
    if (state.role === "host") {
      if (payload.type === "WIN") { broadcast(payload); showWin(payload); }
      else if (payload.type === "NEAR") toast(`提醒：${payload.name} 差一個號碼連線！`);
    } else if (hostConn?.open) {
      hostConn.send(payload);
      if (payload.type === "WIN") showWin(payload);
    }
  };

  const renderCards = () => {
    const wrap = $("cardsContainer");
    wrap.innerHTML = "";
    const n = state.size;
    const fs = n <= 3 ? "1.8rem" : n === 4 ? "1.5rem" : n === 5 ? "1.25rem" : "1rem";

    state.cards.forEach((c) => {
      const mSet = new Set(c.marked);
      const { complete, winSet } = evalCard(c, mSet);
      c.winCells = [...winSet];

      const panel = document.createElement("div");
      panel.className = "card";
      panel.innerHTML = `
        <div class="row-between" style="font-size:.84rem;margin-bottom:6px">
          <span>1~${state.maxNum} ｜ 目標 ${state.targetLines} 線</span>
          <span class="bold" style="color:#1d4ed8">目前：${complete} / ${state.targetLines} 線</span>
        </div>
        <div class="owner-tag">${state.role === "host" ? "主持人" : "玩家"}：${c.owner}</div>
      `;

      const grid = document.createElement("div");
      grid.className = "grid";
      grid.style.gridTemplateColumns = `repeat(${n}, 1fr)`;

      c.nums.forEach((num, idx) => {
        const cell = document.createElement("div");
        cell.className = "cell" + (mSet.has(idx) ? " marked" : "") + (winSet.has(idx) ? " win" : "");
        cell.style.fontSize = fs;
        cell.textContent = num;
        cell.onclick = () => {
          if (!state.drawn.includes(num)) {
            cell.classList.remove("shake"); void cell.offsetWidth; cell.classList.add("shake");
            return toast(`號碼 ${num} 尚未開出`);
          }
          mSet.has(idx) ? mSet.delete(idx) : mSet.add(idx);
          c.marked = [...mSet];
          const res = evalCard(c, mSet);
          c.winCells = [...res.winSet];
          save(); renderCards();

          if (!state.nearNotified && !c.won && res.complete === state.targetLines - 1 && res.near) {
            state.nearNotified = true; save();
            toast("加油，差一個號碼了");
            sendNotice({ type: "NEAR", name: c.owner });
          }
          if (res.complete >= state.targetLines && !c.won) {
            c.won = true; save();
            sendNotice({ type: "WIN", name: c.owner, lines: res.complete });
          }
        };
        grid.appendChild(cell);
      });

      panel.appendChild(grid);
      wrap.appendChild(panel);
    });
  };

  const checkTiredPlayers = () => {
    const drawnSet = new Set(state.drawn);
    const tired = state.cards.find((c) => {
      if (c.won) return false;
      const drawnIdx = new Set(c.nums.map((v, i) => (drawnSet.has(v) ? i : -1)).filter((i) => i >= 0));
      return evalCard(c, drawnIdx).complete >= state.targetLines;
    });
    if (tired) toast(`${tired.owner}，你累了嗎?`);
  };

  const renderAll = () => {
    const last = state.drawn.length ? state.drawn[state.drawn.length - 1] : "-";
    $("latestBall").textContent = last;
    $("drawnCount").textContent = state.drawn.length;
    $("remainText").textContent = `剩餘 ${Math.max(0, state.maxNum - state.drawn.length)} 球`;
    $("drawBtn").disabled = drawing || state.role !== "host" || state.exhausted || state.drawn.length >= state.maxNum;
    renderChips($("drawnList"), state.drawn);
    renderHostStats();

    if (state.role === "guest") {
      $("gDrawnCount").textContent = state.drawn.length;
      $("gLatest").textContent = last;
      renderChips($("gDrawnList"), state.drawn);
    }
    renderCards();
  };

  const showWin = ({ name, lines }) => {
    $("winTitle").textContent = `🎉 ${name} 連線成功！`;
    $("winDesc").textContent = `已達成 ${lines} 條連線（目標 ${state.targetLines} 條）`;
    $("winModal").classList.add("open");
  };

  const broadcast = (data) => conns.forEach((c) => c.open && c.send(data));
  const syncData = () => ({ type: "SYNC", maxNum: state.maxNum, size: state.size, targetLines: state.targetLines, drawn: state.drawn, exhausted: state.exhausted });

  const enterGameUI = () => {
    $("lobbyView").classList.add("hidden");
    $("gameView").classList.remove("hidden");
    $("roomCodeText").textContent = state.roomId;
    $("qrcode").innerHTML = "";
    const url = new URL(location.href); url.searchParams.set("room", state.roomId);
    if (typeof QRCode !== "undefined") {
      new QRCode($("qrcode"), { text: url.toString(), width: 136, height: 136 });
    } else {
      $("qrcode").textContent = "QR Code 載入失敗，請使用房號加入";
    }

    const isHost = state.role === "host";
    $("hostStats").classList.toggle("hidden", !isHost);
    $("hostTabs").classList.toggle("hidden", !isHost);
    $("machineView").classList.toggle("hidden", !isHost);
    $("cardView").classList.toggle("hidden", isHost);
    $("guestDrawnCard").classList.toggle("hidden", isHost);
    $("roleText").textContent = `${isHost ? "主持人" : "玩家"}：${state.name}（${state.roomId}）`;

    if (isHost) {
      $("dome").innerHTML = Array.from({ length: Math.min(state.maxNum, 22) }, (_, i) =>
        `<div class="mini-ball" style="left:${28 + Math.random()*95}px;top:${28 + Math.random()*95}px">${i+1}</div>`
      ).join("");
    }
    renderAll();
  };

  // 主持人刷新：保留玩家清單，直到重新連線或恢復期限到期
  const startHost = (restore = false) => {
    if (restore) {
      state.guests = {};
      state.guestClients = state.guestClients || {};
      const now = Date.now();
      Object.entries(state.guestClients).forEach(([clientId, session]) => {
        if (session.expiresAt && session.expiresAt <= now) {
          delete state.guestClients[clientId];
          return;
        }
        session.peerId = null;
        session.hostRefreshPending = true;
        session.expiresAt = session.expiresAt || now + RECOVERY_MS;
        if (Array.isArray(session.names) && session.names.length) {
          state.guests[`restore:${clientId}`] = session.names;
        }
      });
      enterGameUI();
      save();
    } else {
      const name = $("nameInput").value.trim();
      const pwd = $("pwdInput").value.trim();
      if (!name) return toast("請先輸入暱稱");
      if (pwd !== HOST_PWD) return toast("房間密碼錯誤");
      const maxNum = +$("maxNumInput").value || 50;
      const size = +$("sizeSelect").value || 5;
      const targetLines = +$("linesInput").value || 1;
      if (maxNum < size * size) return toast(`結束數字不可小於 ${size * size}`);
      Object.assign(state, { role: "host", name, maxNum, size, targetLines, drawn: [], exhausted: false, guests: {}, guestClients: {} });
      makeDeck([name]);
      state.roomId = String(Math.floor(1000 + Math.random() * 9000));
      save();
    }

    const bindHostPeer = () => {
      if (peer) { try { peer.destroy(); } catch {} }
      peer = new Peer(state.roomId);
      const thisPeer = peer;
      thisPeer.on("open", () => {
        if (peer !== thisPeer) return;
        clearTimeout(hostRetryTimer); hostRetryTimer = null;
        $("dot").classList.remove("off");
        enterGameUI(); save();
      });
      thisPeer.on("connection", (c) => {
        if (peer !== thisPeer) return c.close();
        conns.push(c);
        c.on("data", (d) => {
          if (d.type === "JOIN") {
            const incoming = (d.names || []).map((n) => String(n).trim()).filter(Boolean);
            const clientId = d.clientId;
            const tabId = d.tabId;
            if (!clientId || !tabId || !incoming.length) {
              c.send({ type: "NAME_TAKEN" });
              return setTimeout(() => c.close(), 150);
            }
            const now = Date.now();
            Object.keys(state.guestClients || {}).forEach((id) => {
              const session = state.guestClients[id];
              if (session.expiresAt && session.expiresAt <= now && !session.peerId) {
                delete state.guestClients[id];
                delete state.guests[`restore:${id}`];
              }
            });
            const previous = state.guestClients[clientId];
            const normalizeName = (name) => String(name).trim().toLocaleLowerCase();
            const existing = new Set([
              normalizeName(state.name),
              ...Object.entries(state.guestClients || {})
                .filter(([id]) => id !== clientId)
                .flatMap(([, session]) => (session.names || []).map(normalizeName))
            ]);
            if (incoming.some((n) => existing.has(normalizeName(n)))) {
              c.send({ type: "NAME_TAKEN" });
              return setTimeout(() => c.close(), 150);
            }
            if (previous?.peerId && previous.peerId !== c.peer && previous.tabId !== tabId) {
              c.send({ type: "NAME_TAKEN" });
              return setTimeout(() => c.close(), 150);
            }
            if (previous?.peerId && previous.peerId !== c.peer) {
              delete state.guests[previous.peerId];
              const oldConn = conns.find((x) => x.peer === previous.peerId);
              if (oldConn && oldConn !== c) oldConn.close();
            }
            const restoredCards = Array.isArray(d.cards) && d.cards.length ? d.cards : (previous?.cards || []);
            delete state.guests[`restore:${clientId}`];
            state.guests[c.peer] = incoming;
            state.guestClients[clientId] = {
              peerId: c.peer, names: incoming, tabId,
              cards: restoredCards, offlineSince: null, hostRefreshPending: false,
              expiresAt: now + RECOVERY_MS, lastSeen: now
            };
            save(); renderHostStats();
            c.send(syncData());
            if (restoredCards.length) c.send({ type: "RESTORE_CARDS", cards: restoredCards });
            toast(`${incoming.join("、")} 加入房間`);
          } else if (d.type === "LEAVE") {
            const session = state.guestClients[d.clientId];
            if (session?.peerId === c.peer) delete state.guestClients[d.clientId];
            delete state.guests[c.peer];
            delete state.guests[`restore:${d.clientId}`];
            save(); renderHostStats();
          } else if (d.type === "DISCONNECT") {
            const session = state.guestClients[d.clientId];
            if (session?.peerId === c.peer) {
              session.peerId = null;
              session.hostRefreshPending = false;
              session.offlineSince = Date.now();
              session.expiresAt = Date.now() + RECOVERY_MS;
            }
            delete state.guests[c.peer];
            delete state.guests[`restore:${d.clientId}`];
            save(); renderHostStats();
          } else if (d.type === "HEARTBEAT") {
            const session = state.guestClients[d.clientId];
            if (session?.peerId === c.peer) {
              session.lastSeen = Date.now();
              session.expiresAt = Date.now() + RECOVERY_MS;
              if (Array.isArray(d.cards) && d.cards.length) session.cards = d.cards;
              save();
            }
          } else if (d.type === "NEAR") {
            toast(`提醒：${d.name} 差一個號碼連線！`);
          } else if (d.type === "WIN") {
            broadcast(d); showWin(d);
          }
        });
        c.on("close", () => {
          const now = Date.now();
          Object.values(state.guestClients || {}).forEach((session) => {
            if (session.peerId === c.peer) {
              session.peerId = null;
              session.offlineSince = session.offlineSince || now;
              session.expiresAt = now + RECOVERY_MS;
              setTimeout(() => {
                if (!session.peerId && session.offlineSince && Date.now() - session.offlineSince >= CLOSE_GRACE_MS) {
                  Object.keys(state.guests).forEach((peerId) => {
                    if (state.guests[peerId] === session.names) delete state.guests[peerId];
                  });
                  renderHostStats();
                }
                save();
              }, CLOSE_GRACE_MS);
            }
          });
          conns = conns.filter((x) => x !== c);
          save(); renderHostStats();
        });
      });
      thisPeer.on("error", (err) => {
        if (peer !== thisPeer) return;
        $("dot").classList.add("off");
        if (restore && ["unavailable-id", "server-error", "socket-error", "socket-closed"].includes(err.type)) {
          try { thisPeer.destroy(); } catch {}
          peer = null;
          clearTimeout(hostRetryTimer);
          hostRetryTimer = setTimeout(bindHostPeer, 1500);
          return;
        }
        if (!restore && err.type === "unavailable-id") {
          state.roomId = String(Math.floor(1000 + Math.random() * 9000));
          save();
          bindHostPeer();
        }
      });
      thisPeer.on("disconnected", () => {
        if (peer !== thisPeer) return;
        $("dot").classList.add("off");
        if (restore) {
          try { thisPeer.destroy(); } catch {}
          peer = null;
          clearTimeout(hostRetryTimer);
          hostRetryTimer = setTimeout(bindHostPeer, 1500);
        }
      });
    };
    bindHostPeer();
    clearInterval(hostCleanupTimer);
    hostCleanupTimer = setInterval(() => {
      const now = Date.now();
      Object.keys(state.guestClients || {}).forEach((id) => {
        const session = state.guestClients[id];
        if (!session.peerId && session.expiresAt && session.expiresAt <= now) {
          delete state.guestClients[id];
          delete state.guests[`restore:${id}`];
        }
      });
      save();
    }, 5000);
  };

  const startGuest = (restore = false) => {
    let joinNames = [];
    if (!restore) {
      const name = $("nameInput").value.trim();
      const roomId = $("roomInput").value.trim();
      const count = +$("cardCountSelect").value || 1;
      if (!name) return toast("加入房間必須輸入暱稱");
      if (!/^\d{4}$/.test(roomId)) return toast("請輸入四位數房間號");
      joinNames = Array.from({ length: count }, (_, i) => (i === 0 ? name : `${name}${i + 1}`));
      Object.assign(state, { role: "guest", name, roomId });
      save();
    } else {
      joinNames = (state.cards || []).map((c) => c.owner);
      if (!joinNames.length) joinNames = [state.name];
      enterGameUI();
    }

    guestClientId = localStorage.getItem(clientKey(state.roomId)) || sessionStorage.getItem("BINGO_CLIENT_ID");
    if (!guestClientId) {
      guestClientId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    }
    localStorage.setItem(clientKey(state.roomId), guestClientId);
    guestTabId = sessionStorage.getItem("BINGO_TAB_ID");
    if (!guestTabId) {
      guestTabId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
      sessionStorage.setItem("BINGO_TAB_ID", guestTabId);
    }
    if (peer) { try { peer.destroy(); } catch {} }
    peer = new Peer();
    const thisPeer = peer;

    const scheduleGuestReconnect = () => {
      if (guestRetryTimer || peer !== thisPeer) return;
      guestRetryTimer = setTimeout(() => {
        guestRetryTimer = null;
        connectHost();
      }, 1500);
    };

    const connectHost = () => {
      if (peer !== thisPeer || !thisPeer.open || hostConn?.open) return;
      const conn = thisPeer.connect(state.roomId, { reliable: true });
      hostConn = conn;
      conn.on("open", () => {
        if (hostConn !== conn) return;
        $("dot").classList.remove("off");
        conn.send({ type: "JOIN", names: joinNames, clientId: guestClientId, tabId: guestTabId, cards: state.cards });
        clearInterval(heartbeatTimer);
        heartbeatTimer = setInterval(() => {
          if (hostConn === conn && conn.open) {
            conn.send({ type: "HEARTBEAT", clientId: guestClientId, cards: state.cards });
            save();
          }
        }, 20000);
      });
      conn.on("data", (d) => {
        if (d.type === "NAME_TAKEN") {
          goHome("暱稱已被使用，請更換其他暱稱後再加入");
        } else if (d.type === "SYNC") {
          const prevLen = state.drawn.length;
          Object.assign(state, { maxNum: d.maxNum, size: d.size, targetLines: d.targetLines, drawn: d.drawn || [], exhausted: !!d.exhausted });
          if (!state.cards.length) makeDeck(joinNames);
          save(); renderAll();
          if (state.drawn.length > prevLen) checkTiredPlayers();
        } else if (d.type === "RESTORE_CARDS") {
          if (Array.isArray(d.cards) && d.cards.length) {
            state.cards = d.cards;
            save(); renderCards();
          }
        } else if (d.type === "ROOM_CLOSED") {
          goHome("主持人已關閉房間，無法恢復原房間");
        } else if (d.type === "WIN") {
          showWin(d);
        }
      });
      conn.on("close", () => {
        clearInterval(heartbeatTimer); heartbeatTimer = null;
        if (hostConn === conn) hostConn = null;
        $("dot").classList.add("off");
        scheduleGuestReconnect();
      });
      conn.on("error", () => {
        clearInterval(heartbeatTimer); heartbeatTimer = null;
        if (hostConn === conn) hostConn = null;
        $("dot").classList.add("off");
        scheduleGuestReconnect();
      });
    };

    thisPeer.on("open", () => {
      if (peer !== thisPeer) return;
      clearTimeout(guestRetryTimer); guestRetryTimer = null;
      if (!restore) enterGameUI();
      save();
      connectHost();
    });
    thisPeer.on("error", () => {
      if (peer === thisPeer) $("dot").classList.add("off");
    });
  };

  window.addEventListener("pagehide", () => {
    if (state.role === "guest" && state.roomId && guestClientId) {
      save();
      if (hostConn?.open) {
        try { hostConn.send({ type: "DISCONNECT", clientId: guestClientId }); } catch {}
      }
    }
  });

  $("createBtn").onclick = () => startHost(false);
  $("joinBtn").onclick = () => startGuest(false);
  $("qrToggleBtn").onclick = () => $("qrBox").classList.toggle("hidden");
  $("winCloseBtn").onclick = () => $("winModal").classList.remove("open");

  $("copyBtn").onclick = async () => {
    const url = new URL(location.href); url.searchParams.set("room", state.roomId);
    try { await navigator.clipboard.writeText(url.toString()); toast("已複製加入連結"); }
    catch { prompt("複製連結：", url.toString()); }
  };

  document.querySelectorAll(".tab").forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      $("machineView").classList.toggle("hidden", t.dataset.tab !== "machineView");
      $("cardView").classList.toggle("hidden", t.dataset.tab !== "cardView");
    };
  });

  $("drawBtn").onclick = () => {
    if (drawing) return;
    if (state.role !== "host") return toast("只有主持人可以開獎");
    const available = Array.from({ length: state.maxNum }, (_, i) => i + 1)
      .filter((n) => !state.drawn.includes(n));
    if (state.exhausted || !available.length) {
      state.exhausted = true;
      save(); renderAll();
      return toast("所有號碼已開出，請開新局");
    }

    drawing = true;
    $("drawBtn").disabled = true;
    $("dome").classList.add("spin");
    setTimeout(() => {
      try {
        const index = Math.floor(Math.random() * available.length);
        state.drawn.push(available[index]);
        state.exhausted = state.drawn.length >= state.maxNum;
        save();
        renderAll();
        broadcast(syncData());
        checkTiredPlayers();
        if (state.exhausted) toast("所有號碼已開出，請開新局");
      } catch (err) {
        console.error("Bingo draw failed:", err);
        toast("開獎失敗，請重新點擊開獎");
      } finally {
        drawing = false;
        $("dome").classList.remove("spin");
        $("drawBtn").disabled = state.exhausted || state.drawn.length >= state.maxNum;
      }
    }, 340);
  };

  $("newRoundBtn").onclick = () => $("confirmModal").classList.add("open");
  $("cancelNewBtn").onclick = () => $("confirmModal").classList.remove("open");
  $("okNewBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    goHome("已開新局並返回首頁");
  };
  $("exitBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    goHome("已退出遊戲");
  };

  let raw = sessionStorage.getItem(KEY);
  if (!raw) {
    const lastRecovery = localStorage.getItem("BINGO_LAST_RECOVERY");
    if (lastRecovery) {
      const recovered = localStorage.getItem(lastRecovery);
      if (recovered) {
        try {
          const item = JSON.parse(recovered);
          if (item?.expiresAt > Date.now() && item?.state?.role === "guest") raw = JSON.stringify(item.state);
          else {
            localStorage.removeItem(lastRecovery);
            localStorage.removeItem("BINGO_LAST_RECOVERY");
          }
        } catch {
          localStorage.removeItem(lastRecovery);
          localStorage.removeItem("BINGO_LAST_RECOVERY");
        }
      }
    }
  }
  if (raw) {
    try {
      const saved = JSON.parse(raw);
      if (saved?.role && saved?.roomId) {
        Object.assign(state, saved);
        state.role === "host" ? startHost(true) : startGuest(true);
        return;
      }
    } catch { sessionStorage.removeItem(KEY); }
  }

  const qRoom = new URLSearchParams(location.search).get("room");
  if (qRoom) { $("roomInput").value = qRoom; toast("已帶入房號，請輸入暱稱加入"); }
})();</escape>
