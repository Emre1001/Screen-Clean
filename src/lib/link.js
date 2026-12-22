// Eine verschlüsselte Verbindung zwischen Zuschauer und Host.
//
// Der Zuschauer eröffnet mit zwei Datenkanälen:
//   ctl  – zuverlässig: Anmeldung, Chat, Klicks, Tasten, Aushandlung der Medien
//   fast – ohne Wiederholung: Mauspositionen (alt = wertlos)
// Danach weist sich jede Seite aus (crypto.js). Vorher gelangt nichts nach außen.
// Medien handelt nur der Host aus, über `ctl` – so kann nichts kollidieren.
import { commit, fingerprint, keyId, nonce, safetyCode, seal, sign, transcript, unseal, verify } from './crypto.js';
import { iceServers } from './net.js';
import { log } from './store.js';

const MAX_MSG = 256 * 1024;
const HANDSHAKE_MS = 20_000;

export class Link {
  onReady = () => {};
  onMessage = () => {};
  onTrack = () => {};
  onClose = () => {};
  onUnstable = () => {};

  /** role: 'host' | 'viewer'; me: { pub, signer }; key: aus dem Code; signal(msg) schickt über den Server */
  constructor({ role, sid, me, key, signal, settings }) {
    Object.assign(this, { role, sid, me, key, signal, ready: false, closed: false, queue: [], nonce: nonce(), chain: Promise.resolve() });
    const pc = new RTCPeerConnection({ iceServers: iceServers(settings), bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require', iceCandidatePoolSize: 1 });
    this.pc = pc;
    pc.onicecandidate = (e) => e.candidate && this.signal({ c: e.candidate.toJSON() });
    pc.ontrack = (e) => this.ready && this.onTrack(e);
    pc.onconnectionstatechange = () => this.onState();
    pc.ondatachannel = (e) => {
      if (this.role === 'host' && ['ctl', 'fast'].includes(e.channel.label) && !this[e.channel.label]) this.channel(e.channel);
      else e.channel.close();
    };
    this.timer = setTimeout(() => !this.ready && this.close('reason.timeout'), HANDSHAKE_MS);
  }

  channel(ch) {
    this[ch.label] = ch;
    ch.binaryType = 'arraybuffer';
    ch.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data.length > MAX_MSG) return;
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!m || typeof m !== 'object') return;
      if (ch.label === 'fast') return this.ready && this.onMessage(m);
      // Der Reihe nach: Prüfen dauert, und nichts darf die Anmeldung überholen
      this.chain = this.chain.then(() => {
        if (this.closed) return undefined;
        if (!this.ready) return this.shake(m).catch((err) => this.close('reason.insecure', err));
        return m.t === 'sdp' ? this.onMedia(m) : this.onMessage(m);
      }).catch((err) => log(`Nachricht: ${err.message}`, 'warn'));
    };
    if (ch.label === 'ctl') ch.onclose = () => this.close('reason.closed');
  }

  // --- Verbindungsaufbau ---------------------------------------------------------
  async open() {
    this.channel(this.pc.createDataChannel('ctl'));
    this.channel(this.pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }));
    this.ctl.onopen = async () => this.raw({ t: 'hello', key: this.me.pub, commit: await commit(this.nonce) });
    await this.pc.setLocalDescription();
    this.signal({ d: this.pc.localDescription.toJSON() });
  }

  /** Nachricht vom Vermittlungsserver: Beschreibung oder Netzwerk-Kandidat. */
  async onSignal({ d, c }) {
    if (this.closed) return;
    try {
      if (d?.type === 'offer' || d?.type === 'answer') {
        if (this.peer && fingerprint(d.sdp) !== this.peer.fp) throw new Error('Fingerabdruck geändert');
        await this.pc.setRemoteDescription({ type: d.type, sdp: d.type === 'answer' && this.tune ? this.tune(d.sdp) : d.sdp });
        for (const x of this.queue.splice(0)) await this.pc.addIceCandidate(x).catch(() => {});
        if (d.type === 'offer') {
          await this.pc.setLocalDescription();
          this.signal({ d: this.pc.localDescription.toJSON() });
        }
      } else if (c) {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(c).catch(() => {});
        else if (this.queue.length < 60) this.queue.push(c);
      }
    } catch (e) {
      log(`Aushandlung: ${e.message}`, 'warn');
    }
  }

  // --- Ausweisen --------------------------------------------------------------------
  async shake(m) {
    const fp = () => ({ mine: fingerprint(this.pc.localDescription?.sdp), theirs: fingerprint(this.pc.remoteDescription?.sdp) });
    const step = `${this.role}:${m.t}`;
    if (step === 'host:hello' && !this.peer) {
      if (typeof m.key !== 'string' || m.key === this.me.pub) throw new Error('eigener Schlüssel');
      this.peer = { key: m.key, commit: m.commit, fp: fp().theirs };
      return this.raw({ t: 'hi', key: this.me.pub, nonce: this.nonce });
    }
    if (step === 'viewer:hi' && !this.peer) {
      this.peer = { key: m.key, nonce: m.nonce, fp: fp().theirs };
      const text = this.agree(fp().mine);
      return this.raw({ t: 'auth', nonce: this.nonce, sig: await sign(this.me.signer, `viewer|${text}`), code: await seal(this.key, text, 'viewer') });
    }
    if (step === 'host:auth' && this.peer && !this.peer.nonce) {
      this.peer.nonce = m.nonce;
      if ((await commit(m.nonce)) !== this.peer.commit) throw new Error('Commitment');
      const text = this.agree(fp().mine);
      if (!(await verify(this.peer.key, m.sig, `viewer|${text}`))) throw new Error('Unterschrift');
      await this.knowsCode(m.code, text, 'viewer');
      this.raw({ t: 'ok', sig: await sign(this.me.signer, `host|${text}`), code: await seal(this.key, text, 'host') });
      return this.finish(text);
    }
    if (step === 'viewer:ok' && this.text) {
      if (!(await verify(this.peer.key, m.sig, `host|${this.text}`))) throw new Error('Unterschrift');
      await this.knowsCode(m.code, this.text, 'host');
      return this.finish(this.text);
    }
    throw new Error(`unerwartet: ${step}`);
  }

  /** Nur wer den Code kennt, kann das verschlüsseln – der Vermittlungsserver nicht. */
  async knowsCode(sealed, text, who) {
    if ((await unseal(this.key, sealed, who).catch(() => '')) !== text) throw new Error('Code-Nachweis');
  }

  agree(mine) {
    const me = { key: this.me.pub, nonce: this.nonce, fp: mine };
    if (!mine || !this.peer.fp || typeof this.peer.nonce !== 'string') throw new Error('Fingerabdruck fehlt');
    this.text = transcript(this.role === 'host' ? { h: me, v: this.peer } : { v: me, h: this.peer });
    return this.text;
  }

  async finish(text) {
    this.sas = await safetyCode(text);
    this.peerId = await keyId(this.peer.key);
    if (this.closed) return;
    this.ready = true;
    clearTimeout(this.timer);
    this.onReady();
  }

  // --- Medien -------------------------------------------------------------------------
  /** Host: aktuelle Spuren anbieten. Läuft schon etwas, wird es danach nachgeholt. */
  async negotiate(restart = false) {
    if (this.closed) return;
    if (restart && this.pc.signalingState === 'have-local-offer') await this.pc.setLocalDescription({ type: 'rollback' });
    if (this.pc.signalingState !== 'stable') {
      this.again = true;
      return;
    }
    await this.pc.setLocalDescription(await this.pc.createOffer({ iceRestart: restart }));
    const d = this.pc.localDescription.toJSON();
    // Bei gestörtem Weg ist auch ctl tot – dann über den Server
    if (restart) this.signal({ d });
    else this.send({ t: 'sdp', d });
  }

  async onMedia({ d }) {
    try {
      if (fingerprint(d?.sdp) !== this.peer.fp) throw new Error('Fingerabdruck geändert');
      if (this.role === 'viewer' && d.type === 'offer') {
        await this.pc.setRemoteDescription(d);
        const a = await this.pc.createAnswer();
        // Opus dekodiert nur dann Stereo, wenn unsere Antwort es verlangt
        await this.pc.setLocalDescription({ type: 'answer', sdp: a.sdp.replace(/useinbandfec=1(?!;stereo)/g, 'useinbandfec=1;stereo=1') });
        this.send({ t: 'sdp', d: this.pc.localDescription.toJSON() });
      } else if (this.role === 'host' && d.type === 'answer') {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: this.tune ? this.tune(d.sdp) : d.sdp });
        this.onNegotiated?.();
      }
    } catch (e) {
      log(`Medien: ${e.message}`, 'warn');
    }
    if (this.again && this.pc.signalingState === 'stable') {
      this.again = false;
      this.negotiate();
    }
  }

  onState() {
    const s = this.pc.connectionState;
    clearTimeout(this.shaky);
    if (s === 'failed' && !this.ready) this.close('reason.noRoute');
    else if (s === 'failed') this.onUnstable();
    else if (s === 'disconnected') this.shaky = setTimeout(() => this.onUnstable(), 1500);
  }

  // --- Senden ----------------------------------------------------------------------------
  raw(m) {
    if (this.ctl?.readyState !== 'open') return false;
    this.ctl.send(JSON.stringify(m));
    return true;
  }

  send(m) {
    return this.ready && this.raw(m);
  }

  /** Positionen: verwerfen statt stauen. */
  sendFast(m) {
    if (!this.ready || this.fast?.readyState !== 'open' || this.fast.bufferedAmount > 4096) return;
    this.fast.send(JSON.stringify(m));
  }

  close(reason = '', err) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.shaky);
    if (err) log(`Verbindung abgelehnt: ${err.message}`, 'error');
    this.pc.close();
    this.onClose(reason);
  }
}
