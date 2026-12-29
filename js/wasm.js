/**
 * Kalamo Bhala - WebAssembly Core Module Loader
 * Exposes window.KalamoWasm for client-side mathematical algorithms,
 * cosine similarity ranking, and entitlement verification.
 */
(function() {
  const KalamoWasm = {
    ready: false,
    instance: null,
    version: 0,

    init: async function() {
      try {
        const wasmUrl = (typeof document !== 'undefined' && document.baseURI)
          ? new URL('vendor/kalamo-core.wasm', document.baseURI).href
          : '/vendor/kalamo-core.wasm';
        const resp = await fetch(wasmUrl);
        if (!resp.ok) {
          console.warn('[Wasm] kalamo-core.wasm not found, using JS fallbacks');
          return false;
        }
        const bytes = await resp.arrayBuffer();
        const { instance } = await WebAssembly.instantiate(bytes, {});
        this.instance = instance;
        this.exports = instance.exports;
        this.version = this.exports.kalamo_version ? this.exports.kalamo_version() : 86;
        this.ready = true;
        const verStr = this.version >= 10000
          ? `v${Math.floor(this.version / 10000)}.${Math.floor((this.version % 10000) / 100)}.${this.version % 100}`
          : `v0.${this.version}`;
        console.log('[Wasm] Kalamo Core WebAssembly initialized (' + verStr + ')');
        return true;
      } catch (err) {
        console.warn('[Wasm] Initialization error:', err);
        return false;
      }
    },

    // 1. Vector Cosine Similarity
    cosineSimilarity: function(vecA, vecB) {
      if (!this.ready || !this.exports.kalamo_cosine_similarity) {
        // Fallback in JS if wasm not loaded
        let dot = 0, normA = 0, normB = 0;
        for (let i = 0; i < vecA.length; i++) {
          dot += vecA[i] * vecB[i];
          normA += vecA[i] * vecA[i];
          normB += vecB[i] * vecB[i];
        }
        const denom = Math.sqrt(normA) * Math.sqrt(normB);
        return denom > 1e-9 ? dot / denom : 0;
      }

      const dim = vecA.length;
      const exp = this.exports;
      const ptrA = exp.kalamo_alloc(dim * 4);
      const ptrB = exp.kalamo_alloc(dim * 4);

      const mem = new Float32Array(exp.memory.buffer, ptrA, dim);
      mem.set(vecA);
      const memB = new Float32Array(exp.memory.buffer, ptrB, dim);
      memB.set(vecB);

      const score = exp.kalamo_cosine_similarity(ptrA, ptrB, dim);
      exp.kalamo_dealloc(ptrA, dim * 4);
      exp.kalamo_dealloc(ptrB, dim * 4);
      return score;
    },

    // 2. Math Voice Token Parser
    parseMathVoice: function(text) {
      if (!this.ready || !this.exports.kalamo_parse_math_voice) {
        return text;
      }
      const exp = this.exports;
      const encoder = new TextEncoder();
      const encoded = encoder.encode(text);
      const len = encoded.length;
      if (len === 0) return text;

      const ptr = exp.kalamo_alloc(len);
      const mem = new Uint8Array(exp.memory.buffer, ptr, len);
      mem.set(encoded);

      const resLen = exp.kalamo_parse_math_voice(ptr, len);
      exp.kalamo_dealloc(ptr, len);

      if (resLen === 0) return text;
      const resPtr = exp.kalamo_last_result_ptr();
      const resBytes = new Uint8Array(exp.memory.buffer, resPtr, resLen);
      return new TextDecoder().decode(resBytes);
    },

    // 3. Entitlement / License Verifier
    verifyEntitlement: function(licenseHash, machineHash, epochDays) {
      if (!this.ready || !this.exports.kalamo_verify_entitlement) {
        return 0; // Default Free / Com 0
      }
      return this.exports.kalamo_verify_entitlement(licenseHash, machineHash, epochDays);
    },

    // 4. Cloud Sync Lineage Reconciliation (0=equal, 1=push, 2=pull, 3=conflict)
    reconcileLineage: function(locSha, remSha, locChain, remChain, locked) {
      const lc = Array.isArray(locChain) ? locChain.join('\n') : String(locChain || '');
      const rc = Array.isArray(remChain) ? remChain.join('\n') : String(remChain || '');
      if (!this.ready || !this.exports.kalamo_reconcile_lineage) {
        if (locSha === remSha) return 0;
        const remInLoc = !!remSha && lc.split('\n').includes(remSha);
        const locInRem = !!locSha && rc.split('\n').includes(locSha);
        if (remInLoc && !locInRem && !locked) return 1;
        if (locInRem && !remInLoc) return 2;
        return 3;
      }
      const exp = this.exports;
      const enc = new TextEncoder();
      const allocStr = (s) => {
        const b = enc.encode(String(s || ''));
        if (!b.length) return [0, 0];
        const p = exp.kalamo_alloc(b.length);
        new Uint8Array(exp.memory.buffer, p, b.length).set(b);
        return [p, b.length];
      };
      const [p1, l1] = allocStr(locSha);
      const [p2, l2] = allocStr(remSha);
      const [p3, l3] = allocStr(lc);
      const [p4, l4] = allocStr(rc);
      const res = exp.kalamo_reconcile_lineage(p1, l1, p2, l2, p3, l3, p4, l4, locked ? 1 : 0);
      for (const [p, l] of [[p1, l1], [p2, l2], [p3, l3], [p4, l4]]) if (p && l) exp.kalamo_dealloc(p, l);
      return res;
    },

    // 5. Cloud Sync Folder Name Normalizer
    cloudFolderName: function(name) {
      const clean = String(name || '').trim();
      if (!clean) return '';
      if (!this.ready || !this.exports.kalamo_cloud_folder_name) {
        if (/[_\-\s]cloudsync$/i.test(clean)) return clean.replace(/[_\-\s]cloudsync$/i, '_CloudSync');
        return /cloudsync$/i.test(clean) ? clean : `${clean}_CloudSync`;
      }
      const exp = this.exports;
      const b = new TextEncoder().encode(clean);
      const p = exp.kalamo_alloc(b.length);
      new Uint8Array(exp.memory.buffer, p, b.length).set(b);
      const n = exp.kalamo_cloud_folder_name(p, b.length);
      exp.kalamo_dealloc(p, b.length);
      if (!n) return '';
      return new TextDecoder().decode(new Uint8Array(exp.memory.buffer, exp.kalamo_last_result_ptr(), n));
    },

    // 6. Reusable Domain Palette Template Engine (Math, Science, etc.)
    applyPaletteTemplate: function(template, selected = '') {
      const tpl = String(template || '');
      const sel = String(selected || '');
      if (this.ready && this.exports.kalamo_palette_apply_template) {
        const exp = this.exports;
        const enc = new TextEncoder();
        const alloc = (s) => {
          const b = enc.encode(s);
          if (!b.length) return [0, 0];
          const p = exp.kalamo_alloc(b.length);
          new Uint8Array(exp.memory.buffer, p, b.length).set(b);
          return [p, b.length];
        };
        const [p1, l1] = alloc(tpl);
        const [p2, l2] = alloc(sel);
        const n = exp.kalamo_palette_apply_template(p1, l1, p2, l2);
        if (p1 && l1) exp.kalamo_dealloc(p1, l1);
        if (p2 && l2) exp.kalamo_dealloc(p2, l2);
        if (n > 0) {
          const raw = new TextDecoder().decode(new Uint8Array(exp.memory.buffer, exp.kalamo_last_result_ptr(), n));
          try { return JSON.parse(raw); } catch {}
        }
      }
      // Pure JS fallback (exact mirror of wasm-core/src/palette.rs)
      let out = '', slot1 = -1, slot2 = -1;
      for (let i = 0; i < tpl.length; i++) {
        if (tpl[i] === '$' && i + 1 < tpl.length && tpl[i + 1] >= '1' && tpl[i + 1] <= '9') {
          const num = tpl[i + 1];
          if (num === '1' && slot1 < 0) {
            if (sel) { out += sel; slot1 = out.length; }
            else slot1 = out.length;
          } else if (num === '2' && slot2 < 0) {
            slot2 = out.length;
          }
          i++;
          continue;
        }
        out += tpl[i];
      }
      const cursor = sel ? (slot2 >= 0 ? slot2 : (slot1 >= 0 ? slot1 : out.length)) : (slot1 >= 0 ? slot1 : out.length);
      return { text: out, cursor };
    },

    // 7. Palette Slot Navigator (Tab / Shift+Tab inside LaTeX / Science formulas)
    nextPaletteSlot: function(text, cursor, reverse = false) {
      const s = String(text || '');
      const pos = Math.max(0, Number(cursor) || 0);
      if (this.ready && this.exports.kalamo_palette_next_slot) {
        const exp = this.exports;
        const b = new TextEncoder().encode(s);
        const p = b.length ? exp.kalamo_alloc(b.length) : 0;
        if (p) new Uint8Array(exp.memory.buffer, p, b.length).set(b);
        const n = exp.kalamo_palette_next_slot(p, b.length, pos, reverse ? 1 : 0);
        if (p) exp.kalamo_dealloc(p, b.length);
        if (n > 0) {
          const raw = new TextDecoder().decode(new Uint8Array(exp.memory.buffer, exp.kalamo_last_result_ptr(), n));
          try { return JSON.parse(raw); } catch {}
        }
      }
      const slots = [];
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '\u25A1') slots.push({ start: i, end: i + 1 });
        else if ((s[i] === '{' || s[i] === '[') && i + 1 < s.length) {
          const close = s[i] === '{' ? '}' : ']';
          if (!(i > 0 && s[i - 1] === '\\') && s[i + 1] === close) slots.push({ start: i + 1, end: i + 1 });
        }
      }
      if (!slots.length) return { start: -1, end: -1 };
      if (!reverse) return slots.find((x) => x.start > pos) || slots[0];
      for (let i = slots.length - 1; i >= 0; i--) if (slots[i].start < pos) return slots[i];
      return slots[slots.length - 1];
    },

    // 8. Word OMML (<m:oMath>) -> LaTeX converter (for client-side PWA .docx import)
    ommlToLatex: function(xml) {
      const s = String(xml || '');
      if (!s || !this.ready || !this.exports.kalamo_omml_to_latex) return '';
      const exp = this.exports;
      const b = new TextEncoder().encode(s);
      const p = exp.kalamo_alloc(b.length);
      new Uint8Array(exp.memory.buffer, p, b.length).set(b);
      const n = exp.kalamo_omml_to_latex(p, b.length);
      exp.kalamo_dealloc(p, b.length);
      if (!n) return '';
      return new TextDecoder().decode(new Uint8Array(exp.memory.buffer, exp.kalamo_last_result_ptr(), n));
    },

    // 9. Offline Deterministic Math & Science Step Verifier (WASM-first with pure-JS fallback)
    checkWorkSteps: function(text) {
      const s = String(text || '');
      if (this.ready && this.exports.kalamo_check_work_steps) {
        const exp = this.exports;
        const b = new TextEncoder().encode(s);
        const p = b.length ? exp.kalamo_alloc(b.length) : 0;
        if (p) new Uint8Array(exp.memory.buffer, p, b.length).set(b);
        const n = exp.kalamo_check_work_steps(p, b.length);
        if (p) exp.kalamo_dealloc(p, b.length);
        if (n > 0) {
          const raw = new TextDecoder().decode(new Uint8Array(exp.memory.buffer, exp.kalamo_last_result_ptr(), n));
          try { return JSON.parse(raw); } catch {}
        }
      }
      return null; // Caller falls back cleanly to JS verifier in workcheck.js
    },

    // 10. Offline Language Auto-Detector for TTS & Writing (WASM-first with 1:1 JS mirror in lang_detect.js)
    detectLanguage: function(text, fallbackLang = 'en-ZA') {
      const s = String(text || '');
      const fb = String(fallbackLang || 'en-ZA');
      if (this.ready && this.exports.kalamo_detect_lang) {
        const exp = this.exports;
        const enc = new TextEncoder();
        const b1 = enc.encode(s);
        const b2 = enc.encode(fb);
        const p1 = b1.length ? exp.kalamo_alloc(b1.length) : 0;
        const p2 = b2.length ? exp.kalamo_alloc(b2.length) : 0;
        if (p1) new Uint8Array(exp.memory.buffer, p1, b1.length).set(b1);
        if (p2) new Uint8Array(exp.memory.buffer, p2, b2.length).set(b2);
        const n = exp.kalamo_detect_lang(p1, b1.length, p2, b2.length);
        if (p1) exp.kalamo_dealloc(p1, b1.length);
        if (p2) exp.kalamo_dealloc(p2, b2.length);
        if (n > 0) {
          const raw = new TextDecoder().decode(new Uint8Array(exp.memory.buffer, exp.kalamo_last_result_ptr(), n));
          try { return JSON.parse(raw); } catch {}
        }
      }
      return null; // Caller falls back cleanly to 1:1 JS detector in lang_detect.js
    },

    // 11. Spoken-Punctuation & Safe Math/Science Symbol Layer (WASM-first with 1:1 JS mirror in spoken_punct.js)
    applySpokenPunctuation: function(text, lang = 'en', autoCap = true) {
      const s = String(text || '');
      const l = String(lang || 'en');
      if (this.ready && this.exports.kalamo_apply_spoken_punct) {
        const exp = this.exports;
        const enc = new TextEncoder();
        const b1 = enc.encode(s);
        const b2 = enc.encode(l);
        const p1 = b1.length ? exp.kalamo_alloc(b1.length) : 0;
        const p2 = b2.length ? exp.kalamo_alloc(b2.length) : 0;
        if (p1) new Uint8Array(exp.memory.buffer, p1, b1.length).set(b1);
        if (p2) new Uint8Array(exp.memory.buffer, p2, b2.length).set(b2);
        const n = exp.kalamo_apply_spoken_punct(p1, b1.length, p2, b2.length, autoCap ? 1 : 0);
        if (p1) exp.kalamo_dealloc(p1, b1.length);
        if (p2) exp.kalamo_dealloc(p2, b2.length);
        if (n > 0) {
          return new TextDecoder().decode(new Uint8Array(exp.memory.buffer, exp.kalamo_last_result_ptr(), n));
        }
        return '';
      }
      return null; // Caller falls back cleanly to 1:1 JS mirror in spoken_punct.js
    }
  };

  window.KalamoWasm = KalamoWasm;
  // Initialize automatically on DOM load
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => KalamoWasm.init());
  } else {
    KalamoWasm.init();
  }
})();
