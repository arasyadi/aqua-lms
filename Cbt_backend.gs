// ============================================================
// KONFIGURASI GLOBAL
// ============================================================
var GEMINI_API_KEY     = "GEMINI API";
var TELEGRAM_BOT_TOKEN = "TELE BOT";
var TELEGRAM_CHAT_ID   = "TELE ID";

// ============================================================
// KONFIGURASI CBT
// ------------------------------------------------------------
// Semua pengaturan per kuis disimpan di aqualearn/cbt_settings/{quizId}.
// Kuis lama yang belum punya field baru otomatis memakai nilai default ini,
// sehingga perilakunya tetap sama seperti sebelum pembaruan.
// ============================================================
var CBT_LATE_GRACE_SECONDS = 120;   // toleransi keterlambatan submit (detik)
var CBT_DASH_TOKEN_HOURS   = 12;    // masa berlaku login dashboard dosen (jam)
var CBT_FAST_RESPONSE_SEC  = 5;     // ambang "respons sangat cepat" (detik)
var CBT_BLOOM_LEVELS       = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'];
var CBT_DIFFICULTY_LEVELS  = ['mudah', 'sedang', 'sulit'];

var CBT_DEFAULT_INTEGRITY_TEXT = [
  "Dengan mencentang kotak di bawah ini, saya menyatakan bahwa:",
  "1. Saya mengerjakan ujian ini secara mandiri, tanpa bantuan orang lain dalam bentuk apa pun.",
  "2. Saya tidak berdiskusi, bertukar, memotret, atau menyebarkan soal maupun jawaban selama dan setelah periode ujian.",
  "3. Saya hanya menggunakan sumber yang diizinkan oleh dosen pengampu.",
  "4. Saya memahami bahwa pelanggaran integritas akademik dapat dikenai sanksi sesuai peraturan akademik yang berlaku, " +
  "dan dosen dapat meminta klarifikasi lisan atas hasil ujian saya."
].join("\n");

var CBT_DEFAULTS = {
  open_at:           "",              // jadwal ujian dibuka (ISO, kosong = langsung)
  deadline:          "",              // batas akhir akses (ISO)
  duration_minutes:  0,               // durasi sejak mahasiswa mulai (0 = tanpa batas)
  display_mode:      "single",        // "single" = satu soal per layar | "all" = semua soal
  allow_back:        true,            // boleh kembali ke soal sebelumnya
  result_release:    "after_deadline",// "after_deadline" | "immediate" | "manual"
  results_released:  false,           // rilis manual oleh dosen
  max_violations:    5,               // batas auto-submit (0 = tidak auto-submit)
  scoring_mode:      "points",        // "points" = berbasis poin | "weighted" = bobot bagian
  weight_pg:         85,
  weight_essay:      15,
  require_integrity: true,
  integrity_text:    CBT_DEFAULT_INTEGRITY_TEXT,
  blueprint_enabled: false,           // aktifkan bank soal + pengacakan terstratifikasi
  blueprint:         [],              // [{type, cpmk, bloom, difficulty, count}]
  seed_salt:         ""
};

// ============================================================
// HELPER UMUM
// ============================================================
function _cbtStr(v)  { return (v === null || v === undefined) ? "" : String(v); }
function _cbtNorm(v) { return _cbtStr(v).trim().toLowerCase(); }
function _cbtRound2(x) { return Math.round((Number(x) || 0) * 100) / 100; }

/** Firebase kadang mengembalikan array sebagai object {0:..,1:..}; samakan jadi array. */
function _cbtToArray(v) {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.filter(function(x) { return x !== null && x !== undefined; });
  if (typeof v === "object") {
    return Object.keys(v).map(function(k) { return v[k]; })
                 .filter(function(x) { return x !== null && x !== undefined; });
  }
  return [];
}

function _cbtParseTime(str) {
  if (!str) return null;
  var t = Date.parse(String(str));
  return isNaN(t) ? null : t;
}

function _cbtIso(ms) { return new Date(ms).toISOString(); }

function _cbtParseJson(str, fallback) {
  if (!str) return fallback;
  if (typeof str === "object") return str;
  try { return JSON.parse(str); } catch (e) { return fallback; }
}

function _cbtQType(q) {
  var t = _cbtStr(q && q.type).toUpperCase();
  return t === "ESSAY" ? "ESSAY" : "PG";
}

function _cbtNormBloom(v) {
  var s = _cbtNorm(v);
  if (!s) return "";
  var m = s.match(/^c?\s*([1-6])$/);
  if (m) return "C" + m[1];
  if (/rememb|ingat|recall|know/.test(s))               return "C1";
  if (/understand|paham|mahami|comprehen/.test(s))      return "C2";
  if (/appl|terap|nerap/.test(s))                       return "C3";
  if (/analy|analis/.test(s))                           return "C4";
  if (/evaluat|evaluasi|menilai/.test(s))               return "C5";
  if (/creat|cipta|kreasi/.test(s))                     return "C6";
  return "";
}

function _cbtNormDifficulty(v) {
  var s = _cbtNorm(v);
  if (!s) return "";
  if (/^(mudah|easy|rendah|low|1|e)$/.test(s))                   return "mudah";
  if (/^(sedang|medium|moderate|menengah|mid|2|m)$/.test(s))      return "sedang";
  if (/^(sulit|sukar|hard|difficult|tinggi|high|3|h|d)$/.test(s)) return "sulit";
  return "";
}

/** Metadata ringkas sebuah soal (dipakai untuk kisi-kisi & analisis). */
function _cbtMeta(q) {
  return {
    type:       _cbtQType(q),
    cpmk:       _cbtStr(q && q.cpmk).trim(),
    bloom:      _cbtNormBloom(q && q.bloom),
    difficulty: _cbtNormDifficulty(q && q.difficulty)
  };
}

function _cbtMedian(arr) {
  var a = arr.filter(function(x) { return typeof x === "number" && !isNaN(x); })
             .sort(function(x, y) { return x - y; });
  if (!a.length) return null;
  var m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function _cbtMean(arr) {
  if (!arr.length) return null;
  return arr.reduce(function(s, x) { return s + x; }, 0) / arr.length;
}

function _cbtSd(arr) {
  if (arr.length < 2) return null;
  var mu = _cbtMean(arr);
  return Math.sqrt(arr.reduce(function(s, x) { return s + (x - mu) * (x - mu); }, 0) / arr.length);
}

function _cbtPearson(x, y) {
  var n = x.length;
  if (n < 3) return null;
  var mx = _cbtMean(x), my = _cbtMean(y), sxy = 0, sxx = 0, syy = 0;
  for (var i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) * (x[i] - mx);
    syy += (y[i] - my) * (y[i] - my);
  }
  if (sxx <= 0 || syy <= 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/** P(X >= k) untuk X ~ Poisson(lambda). */
function _cbtPoissonTail(k, lambda) {
  if (k <= 0) return 1;
  if (!(lambda > 0)) return 0;
  var logFact = 0;
  for (var i = 2; i <= k; i++) logFact += Math.log(i);
  var t = Math.exp(-lambda + k * Math.log(lambda) - logFact);
  var sum = 0;
  for (var j = k; j < k + 1000; j++) {
    sum += t;
    t *= lambda / (j + 1);
    if (t < sum * 1e-12) break;
  }
  return Math.min(1, sum);
}

// ============================================================
// HELPER — Pengacakan deterministik (seeded) di sisi server
// ============================================================
/** FNV-1a + finalizer murmur3 (fmix32): seed yang mirip (NIM berurutan) tetap tersebar acak. */
function _cbtHash(str) {
  var h = 2166136261;
  str = _cbtStr(str);
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** PRNG mulberry32 — deterministik per seed. */
function _cbtRng(seedStr) {
  var a = _cbtHash(seedStr);
  return function() {
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function _cbtShuffle(arr, rng) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rng() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/**
 * Opsi yang maknanya bergantung pada opsi lain ("Semua jawaban benar",
 * "Tidak ada yang benar") dikunci di posisi paling bawah saat opsi diacak.
 */
function _cbtIsPinnedOption(text) {
  var s = _cbtNorm(text).replace(/[.!]+$/, "");
  if (!s) return false;
  return /^(semua|seluruh)\s+(jawaban|pilihan|opsi|pernyataan)?\s*(di\s*atas\s*)?(benar|salah|tepat)\b/.test(s) ||
         /^(semua|seluruh)\s+.{0,25}\bdi\s*atas\b/.test(s) ||
         /^tidak\s+ada\s+(jawaban|pilihan|opsi)?\s*(yang\s+)?(benar|tepat|salah)\b/.test(s) ||
         /^tidak\s+ada\s+.{0,20}\bdi\s*atas\b/.test(s) ||
         /^(all|none|both)\s+of\s+the\s+above\b/.test(s) ||
         _cbtIsLetterRefOption(s);
}

/** Opsi yang merujuk huruf opsi lain ("A dan B benar") tidak valid jika opsi diacak. */
function _cbtIsLetterRefOption(text) {
  var s = _cbtNorm(text).replace(/[.!]+$/, "");
  return /^((jawaban|opsi|pilihan)\s+)?[a-e]\s*(,\s*[a-e]\s*)*(dan|&|serta|atau)\s*[a-e](\s+(benar|salah|tepat))?$/.test(s);
}

/** Urutan indeks opsi: opsi biasa diacak, opsi "terkunci" tetap di bawah. */
function _cbtOptionOrder(options, rng) {
  var normal = [], pinned = [];
  options.forEach(function(opt, i) { (_cbtIsPinnedOption(opt) ? pinned : normal).push(i); });
  return _cbtShuffle(normal, rng).concat(pinned);
}

// ============================================================
// HELPER — Pengaturan ujian
// ============================================================
function _cbtNormalizeBlueprint(rows) {
  return _cbtToArray(rows).map(function(r) {
    return {
      type:       _cbtStr(r.type).toUpperCase() === "ESSAY" ? "ESSAY" : "PG",
      cpmk:       r.cpmk === "*" ? "*" : _cbtStr(r.cpmk).trim(),
      bloom:      r.bloom === "*" ? "*" : _cbtNormBloom(r.bloom),
      difficulty: r.difficulty === "*" ? "*" : _cbtNormDifficulty(r.difficulty),
      count:      Math.max(0, parseInt(r.count, 10) || 0)
    };
  });
}

function _cbtGetSettings(quizId, rawOpt) {
  var raw = rawOpt !== undefined ? (rawOpt || {}) : (fbGet("aqualearn/cbt_settings/" + quizId) || {});
  var s = {};
  for (var k in CBT_DEFAULTS) s[k] = (raw[k] !== undefined && raw[k] !== null) ? raw[k] : CBT_DEFAULTS[k];

  s.duration_minutes  = parseInt(s.duration_minutes, 10) || 0;
  s.max_violations    = Math.max(0, parseInt(s.max_violations, 10));
  if (isNaN(s.max_violations)) s.max_violations = CBT_DEFAULTS.max_violations;
  s.weight_pg         = Number(s.weight_pg);    if (isNaN(s.weight_pg))    s.weight_pg = 85;
  s.weight_essay      = Number(s.weight_essay); if (isNaN(s.weight_essay)) s.weight_essay = 15;
  s.allow_back        = s.allow_back !== false && s.allow_back !== "false";
  s.require_integrity = s.require_integrity !== false && s.require_integrity !== "false";
  s.results_released  = s.results_released === true || s.results_released === "true";
  s.blueprint_enabled = s.blueprint_enabled === true || s.blueprint_enabled === "true";
  if (["single", "all"].indexOf(s.display_mode) === -1)                         s.display_mode = "single";
  if (["after_deadline", "immediate", "manual"].indexOf(s.result_release) === -1) s.result_release = "after_deadline";
  if (["points", "weighted"].indexOf(s.scoring_mode) === -1)                    s.scoring_mode = "points";
  if (!_cbtStr(s.integrity_text).trim()) s.integrity_text = CBT_DEFAULT_INTEGRITY_TEXT;
  s.blueprint = _cbtNormalizeBlueprint(s.blueprint);
  return s;
}

function _cbtBlueprintActive(settings) {
  return !!(settings.blueprint_enabled &&
            settings.blueprint.some(function(r) { return r.count > 0; }));
}

/** Akhir waktu pengerjaan = yang lebih dulu antara (mulai + durasi) dan deadline. */
function _cbtEndMs(settings, startMs) {
  var ends = [];
  if (settings.duration_minutes > 0 && startMs) ends.push(startMs + settings.duration_minutes * 60000);
  var dl = _cbtParseTime(settings.deadline);
  if (dl) ends.push(dl);
  return ends.length ? Math.min.apply(null, ends) : null;
}

function _cbtResultVisible(settings, nowMs) {
  if (settings.results_released) return true;
  if (settings.result_release === "immediate") return true;
  if (settings.result_release === "after_deadline") {
    var dl = _cbtParseTime(settings.deadline);
    return !!dl && nowMs > dl;
  }
  return false;
}

function _cbtReleaseInfo(settings) {
  if (settings.result_release === "immediate") return "Nilai ditampilkan segera setelah ujian dikumpulkan.";
  if (settings.result_release === "after_deadline" && settings.deadline) {
    return "Nilai akan diumumkan setelah periode ujian berakhir (" + _cbtFormatWita(settings.deadline) + ").";
  }
  return "Nilai akan diumumkan oleh dosen setelah seluruh mahasiswa selesai mengerjakan.";
}

function _cbtFormatWita(iso) {
  var t = _cbtParseTime(iso);
  if (!t) return "-";
  return Utilities.formatDate(new Date(t), "Asia/Makassar", "dd/MM/yyyy HH:mm") + " WITA";
}

/** Jumlah soal yang akan diterima setiap mahasiswa. */
function _cbtJumlahSoal(bank, settings) {
  var r = { total: 0, pg: 0, essay: 0 };
  if (_cbtBlueprintActive(settings)) {
    settings.blueprint.forEach(function(row) {
      if (row.type === "ESSAY") r.essay += row.count; else r.pg += row.count;
    });
  } else {
    Object.keys(bank).forEach(function(id) {
      if (bank[id] && bank[id].excluded) return;
      if (_cbtQType(bank[id]) === "ESSAY") r.essay++; else r.pg++;
    });
  }
  r.total = r.pg + r.essay;
  return r;
}

// ============================================================
// HELPER — Pemilihan soal terstratifikasi
// ============================================================
function _cbtRuleMatch(q, rule) {
  var m = _cbtMeta(q);
  if (m.type !== rule.type) return false;
  if (rule.cpmk       !== "*" && _cbtNorm(m.cpmk) !== _cbtNorm(rule.cpmk)) return false;
  if (rule.bloom      !== "*" && m.bloom      !== rule.bloom)              return false;
  if (rule.difficulty !== "*" && m.difficulty !== rule.difficulty)         return false;
  return true;
}

/**
 * Memilih soal untuk satu mahasiswa.
 * - Tanpa kisi-kisi: semua soal (kecuali yang dianulir) dipakai.
 * - Dengan kisi-kisi: setiap baris (strata) diambil acak sebanyak jatahnya,
 *   sehingga setiap mahasiswa mendapat komposisi CPMK/Bloom/kesulitan yang sama.
 * Urutan akhir: PG diacak, lalu Essay diacak.
 */
function _cbtSelectQuestionIds(bank, settings, seedStr) {
  var ids = Object.keys(bank).filter(function(id) { return bank[id] && !bank[id].excluded; }).sort();
  var rng = _cbtRng(seedStr);
  var picked = [], shortfall = [];

  if (_cbtBlueprintActive(settings)) {
    var rules = settings.blueprint
      .map(function(r, i) {
        var spec = (r.cpmk !== "*" ? 1 : 0) + (r.bloom !== "*" ? 1 : 0) + (r.difficulty !== "*" ? 1 : 0);
        return { rule: r, idx: i, spec: spec };
      })
      .filter(function(x) { return x.rule.count > 0; })
      .sort(function(a, b) { return b.spec - a.spec || a.idx - b.idx; });

    var used = {};
    rules.forEach(function(x) {
      var cand = ids.filter(function(id) { return !used[id] && _cbtRuleMatch(bank[id], x.rule); });
      var take = _cbtShuffle(cand, rng).slice(0, x.rule.count);
      if (take.length < x.rule.count) {
        shortfall.push({ rule: x.rule, available: cand.length });
      }
      take.forEach(function(id) { used[id] = true; picked.push(id); });
    });
  } else {
    picked = ids.slice();
  }

  var pg    = _cbtShuffle(picked.filter(function(id) { return _cbtQType(bank[id]) === "PG"; }), rng);
  var essay = _cbtShuffle(picked.filter(function(id) { return _cbtQType(bank[id]) === "ESSAY"; }), rng);
  return { ids: pg.concat(essay), shortfall: shortfall };
}

/** Validasi kisi-kisi terhadap isi bank soal (dicoba dengan beberapa seed). */
function _cbtValidateBlueprint(bank, settings) {
  var problems = [];
  if (!_cbtBlueprintActive(settings)) return { ok: true, problems: problems };
  var seen = {};
  for (var t = 0; t < 12; t++) {
    var res = _cbtSelectQuestionIds(bank, settings, "validasi-" + t);
    res.shortfall.forEach(function(sf) {
      var key = JSON.stringify(sf.rule);
      if (seen[key]) return;
      seen[key] = true;
      problems.push({
        label:     _cbtLabelRule(sf.rule),
        need:      sf.rule.count,
        available: sf.available
      });
    });
  }
  return { ok: problems.length === 0, problems: problems };
}

function _cbtLabelRule(r) {
  return [r.type === "ESSAY" ? "Jawaban Singkat" : "PG",
          r.cpmk === "*" ? "CPMK apa saja" : (r.cpmk || "(tanpa CPMK)"),
          r.bloom === "*" ? "Bloom apa saja" : (r.bloom || "(tanpa Bloom)"),
          r.difficulty === "*" ? "kesulitan apa saja" : (r.difficulty || "(tanpa kesulitan)")].join(" · ");
}

// ============================================================
// HELPER — Skor
// ============================================================
function _cbtSanitizeAnswers(raw) {
  var out = {};
  if (!raw || typeof raw !== "object") return out;
  Object.keys(raw).forEach(function(k) {
    if (!k || k.charAt(0) === "_") return;
    if (!/^[A-Za-z0-9_\-]{1,80}$/.test(k)) return;
    var v = raw[k];
    if (v === null || v === undefined) return;
    out[k] = _cbtStr(v).slice(0, 10000);
  });
  return out;
}

/** Hitung komponen skor dari soal yang diterima mahasiswa. Soal dianulir tidak dihitung. */
function _cbtHitungSkor(bank, ids, answers) {
  var r = { pg_earned: 0, pg_max: 0, pg_correct: 0, pg_count: 0, pg_answered: 0,
            essay_max: 0, essay_count: 0 };
  ids.forEach(function(id) {
    var q = bank[id];
    if (!q || q.excluded) return;
    var p = parseFloat(q.points) || 0;
    if (_cbtQType(q) === "ESSAY") {
      r.essay_max += p; r.essay_count++;
    } else {
      r.pg_max += p; r.pg_count++;
      var ua  = _cbtNorm(answers[id]);
      var key = _cbtNorm(q.correct_answer);
      if (ua) r.pg_answered++;
      if (ua && key && ua === key) { r.pg_earned += p; r.pg_correct++; }
    }
  });
  r.pg_earned = _cbtRound2(r.pg_earned);
  return r;
}

/**
 * Nilai akhir 0–100.
 * - points  : (poin PG + poin essay) / total poin
 * - weighted: bobot PG × %PG + bobot essay × %essay (bagian yang tidak ada diabaikan)
 */
function _cbtSkorAkhir(parts, settings, essayEarned) {
  essayEarned = parseFloat(essayEarned) || 0;
  if (settings.scoring_mode === "weighted") {
    var fPG = parts.pg_count > 0
      ? (parts.pg_max > 0 ? parts.pg_earned / parts.pg_max : parts.pg_correct / parts.pg_count)
      : null;
    var fES = (parts.essay_count > 0 && parts.essay_max > 0) ? essayEarned / parts.essay_max : null;
    var wP = fPG !== null ? settings.weight_pg    : 0;
    var wE = fES !== null ? settings.weight_essay : 0;
    if (wP + wE <= 0) return 0;
    return _cbtRound2(((wP * (fPG || 0)) + (wE * (fES || 0))) / (wP + wE) * 100);
  }
  var tot = parts.pg_max + parts.essay_max;
  return tot > 0 ? _cbtRound2((parts.pg_earned + essayEarned) / tot * 100) : 0;
}

/** Daftar soal yang diterima mahasiswa (sesi baru) atau semua soal (data lama). */
function _cbtAssignedIds(bank, sub, session) {
  var ids = (sub && sub.question_ids) ? _cbtToArray(sub.question_ids)
          : (session && session.question_ids) ? _cbtToArray(session.question_ids)
          : null;
  if (ids && ids.length) return ids;
  var all = Object.keys(bank);
  return all.filter(function(id) { return _cbtQType(bank[id]) === "PG"; }).sort()
            .concat(all.filter(function(id) { return _cbtQType(bank[id]) === "ESSAY"; }).sort());
}

/** Essay earned untuk submission lama (sebelum field essay_earned ada). */
function _cbtEssayEarnedLegacy(sub, bank, parts) {
  if (sub.essay_earned !== undefined && sub.essay_earned !== null) return parseFloat(sub.essay_earned) || 0;
  var answers = _cbtParseJson(sub.answers_json, {});
  if (!answers._essayGraded) return 0;
  var totalMax = 0;
  Object.keys(bank).forEach(function(id) { totalMax += parseFloat(bank[id].points) || 0; });
  var raw = (parseFloat(sub.total_score) || 0) / 100 * totalMax - parts.pg_earned;
  return Math.max(0, _cbtRound2(raw));
}

// ============================================================
// HELPER — Log pelanggaran (format lama & baru)
// ============================================================
function _cbtViolationEntries(raw) {
  var out = [];
  function ambil(x) {
    if (x && typeof x === "object" && (x.alasan !== undefined || x.reason !== undefined)) out.push(x);
  }
  if (!raw) return out;
  if (Array.isArray(raw)) { raw.forEach(ambil); return out; }
  Object.keys(raw).forEach(function(k) {
    if (k === "log") _cbtToArray(raw.log).forEach(ambil);
    else if (k !== "total") ambil(raw[k]);
  });
  out.sort(function(a, b) {
    return (_cbtParseTime(a.ts || a.timestamp || a.time) || 0) - (_cbtParseTime(b.ts || b.timestamp || b.time) || 0);
  });
  return out;
}

function _cbtViolationStats(quizId, userId, rawOpt) {
  var raw = rawOpt !== undefined ? rawOpt : fbGet("aqualearn/cbt_violations/" + quizId + "/" + userId);
  var entries = _cbtViolationEntries(raw);
  var v = 0, e = 0;
  entries.forEach(function(x) { if (x.kind === "event") e++; else v++; });
  return { violations: v, events: e, entries: entries };
}

// ============================================================
// HELPER INTERNAL — Cari courseId / judul kuis dari quizId
// ============================================================
function _getCourseIdDariQuiz(quizId) {
  var allQuiz = fbGet("aqualearn/quiz") || {};
  for (var docKey in allQuiz) {
    var q = allQuiz[docKey];
    if (q.url_form && q.url_form.indexOf("quizId=" + quizId) > -1) {
      if (q.course_id) return q.course_id;
    }
  }
  return null;
}

function _getJudulKuisDariQuiz(quizId) {
  var allQuiz = fbGet("aqualearn/quiz") || {};
  for (var docKey in allQuiz) {
    var q = allQuiz[docKey];
    if (q.url_form && q.url_form.indexOf("quizId=" + quizId) > -1) {
      return { judul: q.title || quizId, courseId: q.course_id || "" };
    }
  }
  return { judul: quizId, courseId: "" };
}

// ============================================================
// KEAMANAN DASHBOARD DOSEN
// ------------------------------------------------------------
// Fungsi dashboard mengembalikan kunci jawaban dan bisa mengubah data,
// sehingga wajib memakai token login dosen. Token disimpan di
// aqualearn/cbt_dash_tokens dan berlaku CBT_DASH_TOKEN_HOURS jam.
// Darurat: set Script Property CBT_DASH_AUTH_OFF = 1 untuk menonaktifkan.
// ============================================================
function loginDashboardCbt(userId, password) {
  userId = _cbtStr(userId).trim();
  if (!userId || !password) return { success: false, message: "ID dan password wajib diisi." };
  var res = checkLogin(userId, password);
  if (!res || !res.success) return { success: false, message: (res && res.message) || "Login gagal." };
  if (_cbtNorm(res.role) !== "dosen") {
    return { success: false, message: "Hanya akun Dosen yang dapat membuka Dashboard CBT." };
  }

  // Bersihkan token kedaluwarsa (ringan, jumlah token kecil)
  try {
    var semua = fbGet("aqualearn/cbt_dash_tokens") || {};
    var now0 = Date.now();
    Object.keys(semua).forEach(function(t) {
      if (!semua[t] || !semua[t].expires || semua[t].expires < now0) fbDelete("aqualearn/cbt_dash_tokens/" + t);
    });
  } catch (e) {}

  var token   = Utilities.getUuid();
  var expires = Date.now() + CBT_DASH_TOKEN_HOURS * 3600000;
  fbPut("aqualearn/cbt_dash_tokens/" + token, { user_id: res.userId, nama: res.name || res.userId, expires: expires });
  return { success: true, token: token, nama: res.name || res.userId, expires: expires };
}

function cekSesiDashboardCbt(token) {
  if (_cbtAuthOff()) return { success: true, nama: "(autentikasi nonaktif)", auth_off: true };
  var u = _cbtDosenDariToken(token);
  return u ? { success: true, nama: u.nama, user_id: u.user_id, expires: u.expires } : { success: false };
}

function logoutDashboardCbt(token) {
  if (!token) return { success: true };
  try { CacheService.getScriptCache().remove("cbtdash_" + token); } catch (e) {}
  if (/^[0-9a-f\-]{20,}$/i.test(String(token))) fbDelete("aqualearn/cbt_dash_tokens/" + token);
  return { success: true };
}

function _cbtAuthOff() {
  try {
    return PropertiesService.getScriptProperties().getProperty("CBT_DASH_AUTH_OFF") === "1";
  } catch (e) { return false; }
}

function _cbtDosenDariToken(token) {
  if (!token || typeof token !== "string" || !/^[0-9a-f\-]{20,}$/i.test(token)) return null;
  var cache = CacheService.getScriptCache();
  var c = cache.get("cbtdash_" + token);
  if (c) {
    var cu = _cbtParseJson(c, null);
    if (cu && cu.expires > Date.now()) return cu;
  }
  var d = fbGet("aqualearn/cbt_dash_tokens/" + token);
  if (!d || !d.expires || Date.now() > d.expires) {
    if (d) fbDelete("aqualearn/cbt_dash_tokens/" + token);
    return null;
  }
  cache.put("cbtdash_" + token, JSON.stringify(d), 600);
  return d;
}

function _cbtWajibDosen(token) {
  if (_cbtAuthOff()) return { user_id: "-", nama: "(autentikasi nonaktif)" };
  var u = _cbtDosenDariToken(token);
  if (!u) throw new Error("AUTH_REQUIRED: Sesi dashboard dosen tidak valid atau sudah kedaluwarsa. Silakan login ulang.");
  return u;
}

// ============================================================
// 1. [LAMA] Mengambil soal untuk mahasiswa (tanpa kunci jawaban)
//    Dipertahankan untuk kompatibilitas. Jika bank soal/kisi-kisi aktif,
//    fungsi ini tidak mengembalikan soal agar isi bank tidak bocor —
//    halaman ujian baru memakai mulaiUjianCbt().
// ============================================================
function getCbtQuestions(quizId) {
  var data = fbGet("aqualearn/cbt_questions/" + quizId);
  if (!data) return [];
  if (_cbtBlueprintActive(_cbtGetSettings(quizId))) return [];

  var questions = [];
  for (var qId in data) {
    if (data[qId].excluded) continue;
    questions.push({
      question_id: qId,
      type:        data[qId].type,
      text:        data[qId].text,
      options:     data[qId].options   || [],
      points:      data[qId].points    || 0,
      image_url:   data[qId].image_url || ""
    });
  }
  return questions;
}

// ============================================================
// 1b. Info ujian untuk layar sebelum mulai (TIDAK memulai timer)
// ============================================================
function getInfoUjianCbt(quizId, userId) {
  quizId = _cbtStr(quizId).trim();
  userId = _cbtStr(userId).trim();
  if (!quizId || !userId) return { success: false, message: "Parameter ujian tidak lengkap." };

  var now      = Date.now();
  var settings = _cbtGetSettings(quizId);
  var bank     = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var acc      = _cbtCekAkses(quizId, userId, settings, bank, now);
  var info     = _cbtInfoPublik(quizId, settings, bank, acc.session, now);

  return { success: true, access: acc.publik, info: info };
}

/**
 * Cek status akses mahasiswa. Jika waktu pengerjaan sudah lewat tetapi belum
 * dikumpulkan, jawaban terakhir (draf) dikumpulkan otomatis.
 */
function _cbtCekAkses(quizId, userId, settings, bank, now) {
  var sub = fbGet("aqualearn/cbt_submissions/" + quizId + "/" + userId);
  if (sub) return { allowed: false, publik: _cbtPublikSubmitted(sub, settings, now) };

  var session = fbGet("aqualearn/cbt_sessions/" + quizId + "/" + userId);
  var openAt  = _cbtParseTime(settings.open_at);
  var dl      = _cbtParseTime(settings.deadline);

  if (session && session.start_time) {
    var end = _cbtEndMs(settings, _cbtParseTime(session.start_time));
    if (end && now > end + CBT_LATE_GRACE_SECONDS * 1000) {
      var fin = _cbtFinalisasiDariDraf(quizId, userId, settings, bank, session, "timeout_reopen");
      var p = _cbtPublikSubmitted(fin || {}, settings, now);
      p.auto_finalized = true;
      return { allowed: false, publik: p };
    }
    return { allowed: true, session: session, publik: { allowed: true, resumed: true } };
  }

  if (openAt && now < openAt) {
    return { allowed: false, publik: { allowed: false, reason: "not_open", open_at: settings.open_at,
                                       open_at_label: _cbtFormatWita(settings.open_at) } };
  }
  if (dl && now > dl) return { allowed: false, publik: { allowed: false, reason: "deadline" } };
  return { allowed: true, session: null, publik: { allowed: true, resumed: false } };
}

function _cbtPublikSubmitted(sub, settings, now) {
  var visible = _cbtResultVisible(settings, now);
  var p = { allowed: false, reason: "submitted", score_visible: visible, release_info: _cbtReleaseInfo(settings) };
  if (visible) p.score = sub.total_score;
  return p;
}

function _cbtInfoPublik(quizId, settings, bank, session, now) {
  var jumlah   = _cbtJumlahSoal(bank, settings);
  var startMs  = (session && session.start_time) ? _cbtParseTime(session.start_time) : now;
  var end      = _cbtEndMs(settings, startMs);
  var dl       = _cbtParseTime(settings.deadline);
  var durMs    = settings.duration_minutes * 60000;
  return {
    title:              _getJudulKuisDariQuiz(quizId).judul,
    total_soal:         jumlah.total,
    pg_count:           jumlah.pg,
    essay_count:        jumlah.essay,
    duration_minutes:   settings.duration_minutes,
    open_at:            settings.open_at,
    open_at_label:      settings.open_at ? _cbtFormatWita(settings.open_at) : "",
    deadline:           settings.deadline,
    deadline_label:     settings.deadline ? _cbtFormatWita(settings.deadline) : "",
    effective_minutes:  end ? Math.max(0, Math.floor((end - startMs) / 60000)) : 0,
    deadline_limits:    !!(dl && durMs && (dl - startMs) < durMs),
    remaining_ms:       end ? end - now : -1,
    started:            !!(session && session.start_time),
    display_mode:       settings.display_mode,
    allow_back:         settings.allow_back,
    max_violations:     settings.max_violations,
    scoring_mode:       settings.scoring_mode,
    weight_pg:          settings.weight_pg,
    weight_essay:       settings.weight_essay,
    require_integrity:  settings.require_integrity,
    integrity_text:     settings.integrity_text,
    integrity_agreed:   !!(session && session.integrity_agreed_at),
    result_release:     settings.result_release,
    release_info:       _cbtReleaseInfo(settings)
  };
}

// ============================================================
// 1c. Mulai / lanjutkan ujian — satu panggilan:
//     validasi akses → catat persetujuan integritas → buat sesi
//     (pilih soal sesuai kisi-kisi) → kirim HANYA soal milik mahasiswa.
// ============================================================
function mulaiUjianCbt(quizId, userId, opts) {
  quizId = _cbtStr(quizId).trim();
  userId = _cbtStr(userId).trim();
  opts   = opts || {};
  if (!quizId || !userId) return { success: false, status: "error", message: "Parameter ujian tidak lengkap." };

  var now      = Date.now();
  var settings = _cbtGetSettings(quizId);
  var bank     = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  if (!Object.keys(bank).length) {
    return { success: false, status: "error", message: "Soal ujian belum tersedia. Hubungi dosen pengampu." };
  }

  var acc = _cbtCekAkses(quizId, userId, settings, bank, now);
  if (!acc.allowed) return { success: false, status: "closed", access: acc.publik };

  var session = acc.session;
  var agreed  = opts.agreed === true;
  if (settings.require_integrity && !agreed && !(session && session.integrity_agreed_at)) {
    return { success: false, status: "need_integrity",
             message: "Anda harus menyetujui pernyataan integritas akademik sebelum memulai." };
  }

  var sessPath = "aqualearn/cbt_sessions/" + quizId + "/" + userId;
  var salt     = settings.seed_salt || quizId;
  var nowIso   = _cbtIso(now);

  if (!session || !session.start_time || !session.question_ids) {
    var sel      = _cbtSelectQuestionIds(bank, settings, salt + "|" + userId);
    var rngOpt   = _cbtRng(salt + "|opt|" + userId);
    var optOrder = {};
    sel.ids.forEach(function(id) {
      if (_cbtQType(bank[id]) === "PG") optOrder[id] = _cbtOptionOrder(_cbtToArray(bank[id].options), rngOpt);
    });
    var patch = {
      session_id:     (session && session.session_id) || ("SESS-" + now),
      start_time:     (session && session.start_time) || nowIso,
      question_ids:   sel.ids,
      option_orders:  JSON.stringify(optOrder),
      blueprint_used: _cbtBlueprintActive(settings),
      shortfall:      sel.shortfall.length ? JSON.stringify(sel.shortfall) : "",
      user_agent:     _cbtStr(opts.ua).slice(0, 250)
    };
    if (agreed) {
      patch.integrity_agreed_at = nowIso;
      patch.integrity_text      = settings.integrity_text;
    }
    fbPatch(sessPath, patch);
    session = session || {};
    for (var k in patch) session[k] = patch[k];
  } else if (agreed && !session.integrity_agreed_at) {
    fbPatch(sessPath, { integrity_agreed_at: nowIso, integrity_text: settings.integrity_text });
    session.integrity_agreed_at = nowIso;
  }

  // ── Susun soal (tanpa kunci jawaban) sesuai urutan sesi ──
  var ids    = _cbtToArray(session.question_ids);
  var orders = _cbtParseJson(session.option_orders, {});
  var questions = [];
  ids.forEach(function(id) {
    var q = bank[id];
    if (!q) return;
    var type = _cbtQType(q);
    var options = [];
    if (type === "PG") {
      var raw   = _cbtToArray(q.options);
      var order = orders[id];
      if (!order || order.length !== raw.length) order = _cbtOptionOrder(raw, _cbtRng(salt + "|opt|" + userId + "|" + id));
      options = order.map(function(i) { return raw[i]; });
    }
    questions.push({
      question_id: id,
      type:        type,
      text:        q.text || "",
      options:     options,
      points:      parseFloat(q.points) || 0,
      image_url:   q.image_url || ""
    });
  });

  var startMs = _cbtParseTime(session.start_time);
  var end     = _cbtEndMs(settings, startMs);
  var vstats  = _cbtViolationStats(quizId, userId);
  var draft   = _cbtParseJson(session.draft_json, null);

  return {
    success:   true,
    status:    "ok",
    questions: questions,
    timing: {
      start_ms:        startMs,
      end_ms:          end,
      remaining_ms:    end ? end - now : -1,
      has_limit:       !!end,
      deadline_limits: !!(end && settings.duration_minutes > 0 && end < startMs + settings.duration_minutes * 60000),
      server_now:      now
    },
    settings: {
      display_mode:   settings.display_mode,
      allow_back:     settings.allow_back,
      max_violations: settings.max_violations,
      scoring_mode:   settings.scoring_mode,
      weight_pg:      settings.weight_pg,
      weight_essay:   settings.weight_essay
    },
    draft:      draft,
    violations: vstats.violations,
    events:     vstats.events
  };
}

// ============================================================
// 1d. Draf jawaban di server (dipanggil berkala dari halaman ujian)
// ============================================================
function simpanDraftCbt(quizId, userId, payload) {
  quizId = _cbtStr(quizId).trim();
  userId = _cbtStr(userId).trim();
  if (!quizId || !userId || !payload) return { success: false, message: "Data draf tidak lengkap." };

  var sessPath = "aqualearn/cbt_sessions/" + quizId + "/" + userId;
  var session  = fbGet(sessPath);
  if (!session || !session.start_time) return { success: false, message: "Sesi ujian tidak ditemukan." };

  var settings = _cbtGetSettings(quizId);
  var end      = _cbtEndMs(settings, _cbtParseTime(session.start_time));
  if (end && Date.now() > end + CBT_LATE_GRACE_SECONDS * 1000) {
    return { success: false, expired: true, message: "Waktu pengerjaan sudah habis." };
  }

  var draft = {
    answers:  _cbtSanitizeAnswers(payload.answers),
    flags:    _cbtToArray(payload.flags).map(_cbtStr).slice(0, 500),
    meta:     (payload.meta && typeof payload.meta === "object") ? payload.meta : {},
    cur:      parseInt(payload.cur, 10) || 0,
    saved_at: Date.now()
  };
  var json = JSON.stringify(draft);
  if (json.length > 400000) return { success: false, message: "Draf terlalu besar." };

  fbPatch(sessPath, { draft_json: json, draft_saved_at: _cbtIso(draft.saved_at) });
  return { success: true, saved_at: draft.saved_at };
}

// ============================================================
// 2. Memproses pengumpulan ujian
//    - Menolak submit ganda (idempoten)
//    - Mengecek waktu di server (lewat toleransi → ditandai terlambat)
//    - Skor hanya dari soal yang diterima mahasiswa
//    - Jumlah pelanggaran dihitung dari log server
//    Essay belum dinilai di sini — dinilai AI / dosen kemudian.
// ============================================================
function submitCbtExam(quizId, userId, answersObj) {
  quizId = _cbtStr(quizId).trim();
  userId = _cbtStr(userId).trim();
  if (!quizId || !userId) return { success: false, message: "Parameter ujian tidak lengkap." };

  var now      = Date.now();
  var settings = _cbtGetSettings(quizId);
  var subPath  = "aqualearn/cbt_submissions/" + quizId + "/" + userId;

  var existing = fbGet(subPath);
  if (existing) return _cbtHasilSubmitPublik(existing, settings, now, true);

  // Penanda "sedang diproses" agar dua permintaan bersamaan tidak saling menimpa
  var cache = CacheService.getScriptCache();
  var ck    = "cbtsub_" + quizId + "_" + userId;
  if (cache.get(ck)) {
    Utilities.sleep(2000);
    existing = fbGet(subPath);
    if (existing) return _cbtHasilSubmitPublik(existing, settings, now, true);
  }
  cache.put(ck, "1", 60);

  try {
    var bank    = fbGet("aqualearn/cbt_questions/" + quizId) || {};
    var session = fbGet("aqualearn/cbt_sessions/" + quizId + "/" + userId);
    var record  = _cbtSimpanSubmission(quizId, userId, settings, bank, session, answersObj || {}, { now: now });
    return _cbtHasilSubmitPublik(record, settings, now, false);
  } finally {
    cache.remove(ck);
  }
}

function _cbtHasilSubmitPublik(sub, settings, now, already) {
  var visible = _cbtResultVisible(settings, now);
  return {
    success:       true,
    already:       !!already,
    score:         visible ? sub.total_score : null,
    score_visible: visible,
    release_info:  _cbtReleaseInfo(settings),
    late:          !!sub.late,
    message:       already ? "Jawaban Anda sudah tercatat sebelumnya." : "Ujian berhasil diselesaikan!"
  };
}

/**
 * Menyusun & menyimpan submission.
 * opts.now        : waktu server
 * opts.finalizeAt : (finalisasi otomatis) waktu akhir pengerjaan yang dianggap sebagai waktu submit
 */
function _cbtSimpanSubmission(quizId, userId, settings, bank, session, rawAnswers, opts) {
  opts = opts || {};
  var now      = opts.now || Date.now();
  var answers  = _cbtSanitizeAnswers(rawAnswers);
  var ids      = _cbtAssignedIds(bank, null, session);
  var parts    = _cbtHitungSkor(bank, ids, answers);
  var vstats   = _cbtViolationStats(quizId, userId);
  var vClient  = parseInt(rawAnswers._violations, 10) || 0;
  var startMs  = (session && session.start_time) ? _cbtParseTime(session.start_time) : null;
  var end      = startMs ? _cbtEndMs(settings, startMs) : _cbtParseTime(settings.deadline);
  var effNow   = opts.finalizeAt || now;
  var late     = !opts.finalizeAt && !!end && now > end + CBT_LATE_GRACE_SECONDS * 1000;

  var metaStr = "";
  var meta = _cbtParseJson(rawAnswers._meta, null);
  if (meta && typeof meta === "object") {
    metaStr = JSON.stringify(meta);
    if (metaStr.length > 300000) metaStr = "";
  }
  var flags = _cbtToArray(_cbtParseJson(rawAnswers._flags, [])).map(_cbtStr).slice(0, 500);

  var record = {
    submit_id:           "CBT-SUB-" + now,
    quiz_id:             quizId,
    user_id:             userId,
    answers_json:        JSON.stringify(answers),
    total_score:         _cbtSkorAkhir(parts, settings, 0),
    timestamp:           _cbtIso(now),
    violations:          Math.max(vstats.violations, vClient),
    events:              vstats.events,
    essay_feedback:      "",
    question_ids:        ids,
    scoring_mode:        settings.scoring_mode,
    pg_earned:           parts.pg_earned,
    pg_max:              parts.pg_max,
    pg_correct:          parts.pg_correct,
    pg_count:            parts.pg_count,
    pg_answered:         parts.pg_answered,
    essay_max:           parts.essay_max,
    essay_count:         parts.essay_count,
    essay_earned:        0,
    meta_json:           metaStr,
    flags_json:          JSON.stringify(flags),
    started_at:          (session && session.start_time) || "",
    duration_seconds:    startMs ? Math.max(0, Math.round((effNow - startMs) / 1000)) : 0,
    late:                late,
    late_seconds:        late ? Math.round((now - end) / 1000) : 0,
    submit_reason:       _cbtStr(rawAnswers._auto || opts.reason || "manual").slice(0, 40),
    integrity_agreed_at: (session && session.integrity_agreed_at) || ""
  };
  if (opts.finalizeAt) record.finalized_at = _cbtIso(now);

  fbPut("aqualearn/cbt_submissions/" + quizId + "/" + userId, record);
  return record;
}

/** Kumpulkan otomatis dari draf terakhir (waktu habis, mahasiswa tidak submit). */
function _cbtFinalisasiDariDraf(quizId, userId, settings, bank, session, reason) {
  var subPath = "aqualearn/cbt_submissions/" + quizId + "/" + userId;
  var ada = fbGet(subPath);
  if (ada) return ada;
  var draft = _cbtParseJson(session && session.draft_json, {}) || {};
  var raw   = {};
  var ans   = draft.answers || {};
  for (var k in ans) raw[k] = ans[k];
  raw._meta  = draft.meta  || {};
  raw._flags = draft.flags || [];
  raw._auto  = reason || "server_finalize";
  var startMs = _cbtParseTime(session && session.start_time);
  var end     = _cbtEndMs(settings, startMs) || Date.now();
  return _cbtSimpanSubmission(quizId, userId, settings, bank, session, raw,
                              { now: Date.now(), finalizeAt: end, reason: reason });
}

/** Finalisasi semua sesi kedaluwarsa pada satu kuis. Mengembalikan jumlah yang difinalisasi. */
function _cbtFinalisasiKuis(quizId, settingsOpt) {
  var settings = settingsOpt || _cbtGetSettings(quizId);
  var sessions = fbGet("aqualearn/cbt_sessions/" + quizId) || {};
  var ids = Object.keys(sessions);
  if (!ids.length) return 0;
  var subs  = fbGet("aqualearn/cbt_submissions/" + quizId) || {};
  var now   = Date.now();
  var bank  = null;
  var count = 0;
  ids.forEach(function(uid) {
    var s = sessions[uid];
    if (subs[uid] || !s || !s.start_time) return;
    var end = _cbtEndMs(settings, _cbtParseTime(s.start_time));
    if (!end || now <= end + CBT_LATE_GRACE_SECONDS * 1000) return;
    bank = bank || fbGet("aqualearn/cbt_questions/" + quizId) || {};
    _cbtFinalisasiDariDraf(quizId, uid, settings, bank, s, "server_finalize");
    count++;
  });
  return count;
}

/** Dijalankan oleh trigger: finalisasi sesi kedaluwarsa di semua kuis aktif. */
function finalisasiSemuaSesiCbtKedaluwarsa() {
  var settingsAll = fbGet("aqualearn/cbt_settings") || {};
  var now   = Date.now();
  var total = 0;
  Object.keys(settingsAll).forEach(function(quizId) {
    try {
      var st = _cbtGetSettings(quizId, settingsAll[quizId]);
      var dl = _cbtParseTime(st.deadline);
      if (!st.duration_minutes && !dl) return;                    // tidak ada batas waktu
      if (dl && now - dl > 30 * 24 * 3600000) return;             // kuis lama (> 30 hari)
      total += _cbtFinalisasiKuis(quizId, st);
    } catch (e) {
      Logger.log("[CBT Finalisasi] " + quizId + ": " + e);
    }
  });
  if (total) Logger.log("[CBT Finalisasi] " + total + " sesi dikumpulkan otomatis.");
  return total;
}

function setupTriggerFinalisasiCbt() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === "finalisasiSemuaSesiCbtKedaluwarsa") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("finalisasiSemuaSesiCbtKedaluwarsa").timeBased().everyMinutes(15).create();
  Logger.log("✅ Trigger finalisasi sesi CBT (tiap 15 menit) berhasil dibuat!");
}

// ============================================================
// 3. Menyimpan soal baru (dari modal LMS)
// ============================================================
function saveCbtQuestion(data) {
  var questionId = "Q-" + new Date().getTime();
  fbPut("aqualearn/cbt_questions/" + data.quizId + "/" + questionId, {
    quiz_id:        data.quizId,
    type:           data.type,
    text:           data.text,
    options:        data.options       || [],
    correct_answer: data.correctAnswer,
    points:         data.points,
    image_url:      data.imageUrl      || "",
    cpmk:           _cbtStr(data.cpmk).trim(),
    bloom:          _cbtNormBloom(data.bloom),
    difficulty:     _cbtNormDifficulty(data.difficulty)
  });
  return { success: true, message: "Soal berhasil ditambahkan ke " + data.quizId + "!" };
}

// ============================================================
// 3b. Import massal soal CBT (CSV NotebookLM Exporter)
//     Pakai fbPatch (1 request) — bukan fbPut per soal (lambat/timeout)
//     Kolom opsional CPMK, Bloom, dan Difficulty ikut disimpan.
// ============================================================
function saveCbtQuestionsBulk(quizId, courseId, questionsArray) {
  if (!quizId) {
    return { success: false, saved: 0, total: 0, message: "quizId kosong." };
  }
  if (!questionsArray || !questionsArray.length) {
    return { success: false, saved: 0, total: 0, message: "Tidak ada soal untuk diimpor." };
  }

  var baseTime   = new Date().getTime();
  var bulkData   = {};
  var savedCount = 0;

  questionsArray.forEach(function(q, idx) {
    var text = String(q.text || "").trim();
    if (!text) return; // lewati baris kosong

    var questionId = "Q-" + (baseTime + idx); // idx menjamin key unik dalam 1 batch
    bulkData[questionId] = {
      quiz_id:        quizId,
      type:           "PG",
      text:           text,
      options:        q.options || [],
      correct_answer: q.correctAnswer || "",
      points:         parseFloat(q.points) || 0,
      image_url:      "",
      hint:           q.hint || "",
      rationale:      q.rationale || "",
      cpmk:           _cbtStr(q.cpmk).trim(),
      bloom:          _cbtNormBloom(q.bloom),
      difficulty:     _cbtNormDifficulty(q.difficulty),
      source:         "notebooklm_import"
    };
    savedCount++;
  });

  if (savedCount === 0) {
    return { success: false, saved: 0, total: questionsArray.length, message: "Tidak ada soal valid untuk diimpor." };
  }

  fbPatch("aqualearn/cbt_questions/" + quizId, bulkData);

  return {
    success: true,
    saved:   savedCount,
    total:   questionsArray.length,
    message: savedCount + " dari " + questionsArray.length + " soal berhasil diimpor ke " + quizId + "!"
  };
}

// ============================================================
// 4. [LAMA] Menyimpan deadline dan durasi (dari modal LMS)
//    Sekarang hanya memperbarui field yang dikirim (patch), sehingga
//    pengaturan lain (kisi-kisi, bobot, dll.) tidak ikut terhapus.
//    null/undefined = tidak diubah.
// ============================================================
function saveCbtSettings(quizId, deadlineStr, durationMinutes) {
  if (!quizId) return { success: false, message: "ID kuis kosong." };
  var patch = {};
  if (deadlineStr !== undefined && deadlineStr !== null) patch.deadline = _cbtStr(deadlineStr);
  if (durationMinutes !== undefined && durationMinutes !== null && durationMinutes !== "") {
    patch.duration_minutes = Math.max(0, parseInt(durationMinutes, 10) || 0);
  }
  if (!Object.keys(patch).length) return { success: false, message: "Tidak ada pengaturan yang diubah." };
  fbPatch("aqualearn/cbt_settings/" + quizId, patch);
  return { success: true, message: "Pengaturan waktu kuis " + quizId + " disimpan!" };
}

// ============================================================
// 5. [LAMA] Catat waktu mulai & kembalikan sisa durasi
//    (halaman ujian baru memakai mulaiUjianCbt)
// ============================================================
function startCbtSession(quizId, userId) {
  var settings = _cbtGetSettings(quizId);
  var sesiData = fbGet("aqualearn/cbt_sessions/" + quizId + "/" + userId);
  var startTime;

  if (sesiData && sesiData.start_time) {
    startTime = _cbtParseTime(sesiData.start_time);
  } else {
    startTime = new Date().getTime();
    fbPatch("aqualearn/cbt_sessions/" + quizId + "/" + userId, {
      session_id: "SESS-" + startTime,
      start_time: _cbtIso(startTime)
    });
  }

  var end = _cbtEndMs(settings, startTime);
  return {
    startTime:   startTime,
    durationMs:  settings.duration_minutes * 60 * 1000,
    remainingMs: end ? end - new Date().getTime() : -1,
    hasDuration: !!end
  };
}

// ============================================================
// 6. [LAMA] Validasi akses mahasiswa (double submit, jadwal, deadline, timeout)
// ============================================================
function validateCbtAccess(quizId, userId) {
  var settings = _cbtGetSettings(quizId);
  var bank     = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  return _cbtCekAkses(quizId, userId, settings, bank, Date.now()).publik;
}

// ============================================================
// 7. Analitik kuis untuk dashboard dosen (tabel mahasiswa)
// ============================================================
function getCbtAnalytics(quizId, courseIdParams, token) {
  _cbtWajibDosen(token);
  var settings = _cbtGetSettings(quizId);

  // Kumpulkan otomatis sesi yang waktunya sudah habis
  var finalized = 0;
  try { finalized = _cbtFinalisasiKuis(quizId, settings); } catch (e) { Logger.log(e); }

  var safeCourseId = courseIdParams ? String(courseIdParams).trim() : null;
  if (!safeCourseId) safeCourseId = _getCourseIdDariQuiz(quizId);

  var usersData       = fbGet("aqualearn/users")       || {};
  var enrollmentsData = safeCourseId ? (fbGet("aqualearn/enrollments/" + safeKey(safeCourseId)) || {}) : {};
  var submissionsData = fbGet("aqualearn/cbt_submissions/" + quizId) || {};
  var sessionsData    = fbGet("aqualearn/cbt_sessions/" + quizId)    || {};
  var bank            = fbGet("aqualearn/cbt_questions/" + quizId)   || {};
  var now             = Date.now();
  var map = {}, order = [];

  function tambah(uid, terdaftar) {
    if (map[uid]) return map[uid];
    map[uid] = {
      userId:     uid,
      nama:       (usersData[uid] && usersData[uid].nama_lengkap) || (terdaftar ? "Unknown" : "Tidak Terdaftar"),
      status:     "Belum",
      score:      "-",
      violations: 0,
      events:     0
    };
    order.push(uid);
    return map[uid];
  }

  Object.keys(enrollmentsData).forEach(function(uKey) { tambah(uKey, true); });

  Object.keys(sessionsData).forEach(function(uid) {
    var s = sessionsData[uid];
    if (!s || !s.start_time || submissionsData[uid]) return;
    var st  = tambah(uid, false);
    var end = _cbtEndMs(settings, _cbtParseTime(s.start_time));
    st.status       = "Mengerjakan";
    st.started_at   = s.start_time;
    st.remaining_ms = end ? end - now : -1;
    st.integrity    = !!s.integrity_agreed_at;
    st.draft_at     = s.draft_saved_at || "";
  });

  var sudah = 0, mengerjakan = 0;
  Object.keys(submissionsData).forEach(function(uid) {
    var sub = submissionsData[uid];
    var st  = tambah(uid, false);
    var answers = _cbtParseJson(sub.answers_json, {});
    st.status           = "Sudah";
    st.score            = sub.total_score;
    st.violations       = sub.violations || 0;
    st.events           = sub.events || 0;
    st.duration_seconds = sub.duration_seconds || null;
    st.late             = !!sub.late;
    st.late_seconds     = sub.late_seconds || 0;
    st.submit_reason    = sub.submit_reason || "";
    st.integrity        = !!sub.integrity_agreed_at;
    st.timestamp        = sub.timestamp || "";
    st.essay_pending    = (parseInt(sub.essay_count, 10) > 0 || _cbtAdaEssay(bank, sub)) && !answers._essayGraded;
    sudah++;
  });
  order.forEach(function(uid) { if (map[uid].status === "Mengerjakan") mengerjakan++; });

  var jumlah = _cbtJumlahSoal(bank, settings);
  return {
    total:       order.length,
    sudah:       sudah,
    mengerjakan: mengerjakan,
    finalized:   finalized,
    students:    order.map(function(uid) { return map[uid]; }),
    quiz: {
      title:            _getJudulKuisDariQuiz(quizId).judul,
      bank_size:        Object.keys(bank).length,
      per_student:      jumlah,
      blueprint_active: _cbtBlueprintActive(settings),
      result_visible:   _cbtResultVisible(settings, now),
      result_release:   settings.result_release,
      results_released: settings.results_released,
      deadline:         settings.deadline,
      open_at:          settings.open_at,
      duration_minutes: settings.duration_minutes,
      scoring_mode:     settings.scoring_mode
    }
  };
}

function _cbtAdaEssay(bank, sub) {
  var ids = _cbtAssignedIds(bank, sub, null);
  return ids.some(function(id) { return bank[id] && _cbtQType(bank[id]) === "ESSAY"; });
}

// ============================================================
// 8. Proses penilaian essay SATU mahasiswa — 1 request Gemini
//    Dipanggil per-mahasiswa dari frontend (loop di Dashboard)
// ============================================================
function prosesSatuMahasiswaEssay(quizId, userId, token) {
  _cbtWajibDosen(token);
  var soalData   = fbGet("aqualearn/cbt_questions/"  + quizId);
  var submitData = fbGet("aqualearn/cbt_submissions/" + quizId + "/" + userId);

  if (!soalData || !submitData) {
    return { success: false, skipped: false, message: "Data tidak ditemukan untuk " + userId };
  }

  var answersObj = _cbtParseJson(submitData.answers_json, {});
  if (answersObj._essayGraded) {
    return { success: true, skipped: true, userId: userId, message: "Sudah dinilai sebelumnya." };
  }

  var settings = _cbtGetSettings(quizId);
  var ids      = _cbtAssignedIds(soalData, submitData, null);
  var parts    = _cbtHitungSkor(soalData, ids, answersObj);

  var daftarEssay = [];
  ids.forEach(function(qId) {
    var q = soalData[qId];
    if (!q || q.excluded || _cbtQType(q) !== "ESSAY") return;
    daftarEssay.push({
      qId:     qId,
      text:    q.text,
      rubrik:  q.correct_answer,
      maxPoin: parseFloat(q.points) || 0,
      jawaban: _cbtStr(answersObj[qId]).trim()
    });
  });

  if (daftarEssay.length === 0) {
    return { success: true, skipped: true, userId: userId, message: "Tidak ada soal essay." };
  }

  // Panggil Gemini — 1 request untuk semua soal essay sekaligus
  var hasilBatch = _panggilGeminiBatch(daftarEssay);
  var semuaGagal = daftarEssay.every(function(s) { return hasilBatch[s.qId] && hasilBatch[s.qId].gagal; });
  if (semuaGagal) {
    // Jangan tandai sudah dinilai agar bisa dicoba ulang
    return { success: false, skipped: false, userId: userId,
             message: "AI gagal menilai: " + _cbtStr(hasilBatch[daftarEssay[0].qId].alasan).slice(0, 160) };
  }

  var detail = {};
  daftarEssay.forEach(function(s) {
    var h = hasilBatch[s.qId] || { skor: 0, alasan: "Tidak ada response AI." };
    detail[s.qId] = { skor: h.skor, max: s.maxPoin, alasan: h.alasan, oleh: "AI" };
  });

  answersObj._essayGraded = true;
  var hasil = _cbtTerapkanNilaiEssay(quizId, userId, submitData, soalData, settings, parts, ids, detail, answersObj);
  return {
    success:    true,
    skipped:    false,
    userId:     userId,
    finalScore: hasil.total_score,
    message:    "Berhasil. Skor: " + hasil.total_score
  };
}

/** Simpan nilai essay (AI atau manual) + hitung ulang nilai akhir + susun feedback. */
function _cbtTerapkanNilaiEssay(quizId, userId, sub, bank, settings, parts, ids, detail, answersObj) {
  var essayEarned = 0;
  var urut = ids.filter(function(id) { return detail[id]; });
  urut.forEach(function(id) { essayEarned += parseFloat(detail[id].skor) || 0; });
  essayEarned = _cbtRound2(essayEarned);
  var finalSkor = _cbtSkorAkhir(parts, settings, essayEarned);

  var fb = "=== REKAP SKOR ===\n"
         + "PG: " + parts.pg_earned + "/" + parts.pg_max + " poin ("
         + parts.pg_correct + "/" + parts.pg_count + " benar)"
         + (settings.scoring_mode === "weighted" ? " · bobot " + settings.weight_pg + "%" : "") + "\n";
  urut.forEach(function(id, i) {
    fb += "Essay " + (i + 1) + ": " + detail[id].skor + "/" + detail[id].max + " poin\n";
  });
  if (settings.scoring_mode === "weighted") fb += "Bobot jawaban singkat/essay: " + settings.weight_essay + "%\n";
  fb += "Total: " + finalSkor + "/100\n\n";
  urut.forEach(function(id, i) {
    fb += "Essay " + (i + 1) + " [" + detail[id].skor + "/" + detail[id].max + " poin]: "
        + (detail[id].oleh === "Dosen" ? "(Dinilai dosen) " : "") + detail[id].alasan + "\n\n";
  });

  var patch = {
    answers_json:      JSON.stringify(answersObj),
    total_score:       finalSkor,
    essay_feedback:    fb,
    essay_earned:      essayEarned,
    essay_detail_json: JSON.stringify(detail),
    pg_earned:         parts.pg_earned,
    pg_max:            parts.pg_max,
    pg_correct:        parts.pg_correct,
    pg_count:          parts.pg_count,
    essay_max:         parts.essay_max,
    essay_count:       parts.essay_count,
    scoring_mode:      settings.scoring_mode
  };
  fbPatch("aqualearn/cbt_submissions/" + quizId + "/" + userId, patch);
  return patch;
}

// ============================================================
// 8b. Nilai essay manual oleh dosen (koreksi hasil AI)
// ============================================================
function setNilaiEssayManual(quizId, userId, questionId, skor, catatan, token) {
  _cbtWajibDosen(token);
  var bank = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var sub  = fbGet("aqualearn/cbt_submissions/" + quizId + "/" + userId);
  var q    = bank[questionId];
  if (!sub) return { success: false, message: "Submission tidak ditemukan." };
  if (!q || _cbtQType(q) !== "ESSAY") return { success: false, message: "Soal essay tidak ditemukan." };

  var maxP = parseFloat(q.points) || 0;
  var nilai = parseFloat(skor);
  if (isNaN(nilai) || nilai < 0 || nilai > maxP) {
    return { success: false, message: "Skor harus antara 0 dan " + maxP + "." };
  }

  var settings = _cbtGetSettings(quizId);
  var answers  = _cbtParseJson(sub.answers_json, {});
  var ids      = _cbtAssignedIds(bank, sub, null);
  var parts    = _cbtHitungSkor(bank, ids, answers);
  var detail   = _cbtParseJson(sub.essay_detail_json, null) || _cbtDetailEssayLegacy(sub, bank, ids);

  // Lengkapi detail essay lain yang belum punya nilai (0, belum dinilai)
  ids.forEach(function(id) {
    if (bank[id] && !bank[id].excluded && _cbtQType(bank[id]) === "ESSAY" && !detail[id]) {
      detail[id] = { skor: 0, max: parseFloat(bank[id].points) || 0, alasan: "Belum dinilai.", oleh: "-" };
    }
  });
  detail[questionId] = {
    skor: _cbtRound2(nilai), max: maxP,
    alasan: _cbtStr(catatan).trim().slice(0, 1000) || "Nilai ditetapkan dosen.", oleh: "Dosen"
  };

  var semuaDinilai = ids.every(function(id) {
    return !bank[id] || bank[id].excluded || _cbtQType(bank[id]) !== "ESSAY" || (detail[id] && detail[id].oleh !== "-");
  });
  if (semuaDinilai) answers._essayGraded = true;

  var hasil = _cbtTerapkanNilaiEssay(quizId, userId, sub, bank, settings, parts, ids, detail, answers);
  return { success: true, total_score: hasil.total_score, message: "Nilai essay disimpan. Nilai akhir: " + hasil.total_score };
}

/**
 * Submission lama (sebelum essay_detail_json ada) menyimpan nilai essay hanya
 * di teks feedback: "Essay N [x/y poin]: alasan". Urutan N = urutan soal essay
 * berdasarkan ID — sama dengan urutan _cbtAssignedIds untuk data lama.
 */
function _cbtDetailEssayLegacy(sub, bank, ids) {
  var detail = {};
  var fb = _cbtStr(sub && sub.essay_feedback);
  if (!fb) return detail;
  var essayIds = ids.filter(function(id) { return bank[id] && _cbtQType(bank[id]) === "ESSAY"; });
  var re = /Essay\s+(\d+)\s+\[([\d.]+)\/([\d.]+)\s*poin\]:\s*([\s\S]*?)(?=\nEssay\s+\d+\s+\[|$)/g;
  var m;
  while ((m = re.exec(fb)) !== null) {
    var id = essayIds[parseInt(m[1], 10) - 1];
    if (!id) continue;
    detail[id] = { skor: parseFloat(m[2]) || 0, max: parseFloat(m[3]) || 0, alasan: m[4].trim(), oleh: "AI" };
  }
  return detail;
}

// ============================================================
// Helper — Kirim SEMUA soal essay dalam 1 prompt ke Gemini
// Return: { qId: { skor, alasan, gagal? }, ... }
// ============================================================
function _panggilGeminiBatch(soalList) {
  var promptLines = [
    "Kamu adalah sistem CBT penilai otomatis. Adil dan objektif.",
    "Nilai setiap jawaban mahasiswa berikut berdasarkan rubrik masing-masing.",
    ""
  ];

  soalList.forEach(function(s, i) {
    promptLines.push("=== SOAL " + (i + 1) + " (ID: " + s.qId + ", Maks: " + s.maxPoin + " poin) ===");
    promptLines.push("Pertanyaan: " + s.text);
    promptLines.push("Rubrik: " + s.rubrik);
    promptLines.push("Jawaban Mahasiswa: " + (s.jawaban || "(kosong)"));
    promptLines.push("");
  });

  promptLines.push("Balas HANYA dalam format JSON berikut, tanpa teks lain:");
  promptLines.push("{");
  soalList.forEach(function(s, i) {
    var comma = i < soalList.length - 1 ? "," : "";
    promptLines.push('  "' + s.qId + '": { "nilai": [angka 0-' + s.maxPoin + '], "alasan": "[maks 2 kalimat]" }' + comma);
  });
  promptLines.push("}");

  var url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=" + GEMINI_API_KEY;
  var MAX_RETRY = 3;
  var lastError = "";

  for (var attempt = 1; attempt <= MAX_RETRY; attempt++) {
    try {
      var response = UrlFetchApp.fetch(url, {
        method:             "post",
        contentType:        "application/json",
        payload:            JSON.stringify({ contents: [{ parts: [{ text: promptLines.join("\n") }] }] }),
        muteHttpExceptions: true
      });

      var json = JSON.parse(response.getContentText());

      if (json.error) {
        lastError    = json.error.message;
        var retrySec = _parseRetryDelay(lastError);
        var sleepMs  = retrySec > 0 ? (retrySec * 1000 + 1000) : (6000 * Math.pow(2, attempt));
        Logger.log('[GeminiBatch Retry] Attempt ' + attempt + '/' + MAX_RETRY
                 + ' — sleep ' + (sleepMs / 1000).toFixed(1) + 's. Error: ' + lastError);
        if (attempt < MAX_RETRY) Utilities.sleep(sleepMs);
        continue;
      }

      var rawText   = json.candidates[0].content.parts[0].text;
      var cleanText = rawText.replace(/```json|```/gi, '').trim();
      var parsed    = JSON.parse(cleanText);

      var hasil = {};
      soalList.forEach(function(s) {
        var entry = parsed[s.qId];
        if (entry && typeof entry.nilai !== 'undefined') {
          hasil[s.qId] = {
            skor:   Math.min(Math.max(parseFloat(entry.nilai) || 0, 0), s.maxPoin),
            alasan: String(entry.alasan || "")
          };
        } else {
          hasil[s.qId] = { skor: 0, alasan: "Tidak ada response untuk soal ini." };
        }
      });

      return hasil;

    } catch(e) {
      lastError = e.toString();
      var sleepMs2 = 6000 * Math.pow(2, attempt);
      Logger.log('[GeminiBatch Error] Attempt ' + attempt + ' — ' + lastError);
      if (attempt < MAX_RETRY) Utilities.sleep(sleepMs2);
    }
  }

  // Gagal total — tandai gagal agar tidak dianggap sudah dinilai
  var fallback = {};
  soalList.forEach(function(s) {
    fallback[s.qId] = { skor: 0, alasan: "Gagal setelah " + MAX_RETRY + " percobaan: " + lastError, gagal: true };
  });
  return fallback;
}

// ============================================================
// Helper — Ekstrak angka detik dari pesan "Please retry in X.XXs"
// ============================================================
function _parseRetryDelay(pesanError) {
  if (!pesanError) return 0;
  var match = pesanError.match(/retry in\s+([\d.]+)s/i);
  return match ? Math.ceil(parseFloat(match[1])) : 0;
}

// ============================================================
// 9. Catat log pelanggaran & kejadian anti-cheat dari CBT.html
//    Ditulis dengan PATCH berkunci unik → tidak ada read-modify-write,
//    sehingga log tidak hilang saat beberapa kiriman datang bersamaan.
//    kind: "violation" (dihitung) | "event" (hanya dicatat, mis. offline)
// ============================================================
function logCbtViolations(quizId, userId, violations) {
  quizId = _cbtStr(quizId).trim();
  userId = _cbtStr(userId).trim();
  if (!quizId || !userId || !violations || !violations.length) return false;
  var patch = {};
  var nowIso = new Date().toISOString();
  _cbtToArray(violations).slice(0, 50).forEach(function(v, i) {
    var key = "v" + Date.now() + "_" + i + "_" + Utilities.getUuid().slice(0, 6);
    patch[key] = {
      alasan:    _cbtStr(v && (v.alasan || v.reason)).slice(0, 300) || "Tidak ada keterangan",
      kind:      (v && v.kind === "event") ? "event" : "violation",
      no:        parseInt(v && v.no, 10) || 0,
      ts:        _cbtStr(v && v.ts) || nowIso,
      server_ts: nowIso
    };
  });
  fbPatch("aqualearn/cbt_violations/" + quizId + "/" + userId + "/log", patch);
  return true;
}

// ============================================================
// 11. Ambil kuis milik kelas + enrich dengan info deadline/durasi CBT
// ============================================================
function getCourseQuizzesWithCbtInfo(courseId) {
  var quizzesData = fbGet("aqualearn/quiz")          || {};
  var cbtSettings = fbGet("aqualearn/cbt_settings")  || {};
  var quizzes     = [];

  for (var quizId in quizzesData) {
    var q = quizzesData[quizId];
    if (q.course_id !== courseId) continue;

    var urlForm   = q.url_form || "";
    var cbtQuizId = "";
    var deadline  = "";
    var duration  = 0;

    var match = urlForm.match(/quizId=([^&\s]+)/);
    if (match && match[1]) cbtQuizId = match[1].trim();

    if (cbtQuizId && cbtSettings[cbtQuizId]) {
      deadline = cbtSettings[cbtQuizId].deadline                     || "";
      duration = parseInt(cbtSettings[cbtQuizId].duration_minutes)   || 0;
    }

    quizzes.push({
      quiz_id:            quizId,
      course_id:          courseId,
      title:              q.title || "",
      url_form:           urlForm,
      dikerjakan:         false,
      cbt_deadline:       deadline,
      cbt_duration_menit: duration
    });
  }

  return quizzes;
}

// ============================================================
// 12. Ambil daftar kuis CBT milik kelas (untuk dropdown modal soal)
// ============================================================
function getQuizzesForCourse(courseId) {
  var quizzesData = fbGet("aqualearn/quiz") || {};
  var quizArray   = [];

  for (var docKey in quizzesData) {
    var q = quizzesData[docKey];
    if (q.course_id !== courseId) continue;
    if (!q.url_form || q.url_form.indexOf("quizId=") === -1) continue;

    var match = q.url_form.match(/quizId=([^&\s]+)/);
    if (!match || !match[1]) continue;

    quizArray.push({ quizId: match[1].trim(), title: q.title || match[1].trim() });
  }

  return quizArray;
}

// ============================================================
// 13. Sinkronisasi nilai CBT ke rekap nilai kelas
// ============================================================
function submitNilaiCbtKeGrades(quizId, courseIdParam, jenisNilai, token) {
  _cbtWajibDosen(token);
  var safeCourseId = courseIdParam ? String(courseIdParam).trim() : null;
  if (!safeCourseId) safeCourseId = _getCourseIdDariQuiz(quizId);
  if (!safeCourseId) return { success: false, message: "Gagal mendeteksi ID Kelas." };

  var cKey    = safeKey(safeCourseId);
  var members = fbGet("aqualearn/enrollments/" + cKey) || {};

  if (Object.keys(members).length === 0) {
    return { success: false, message: "Tidak ada mahasiswa terdaftar di kelas " + safeCourseId + "." };
  }

  var submissionsData  = fbGet("aqualearn/cbt_submissions/" + quizId) || {};
  var bank             = fbGet("aqualearn/cbt_questions/" + quizId)   || {};
  var jKey             = safeJenisNilai(jenisNilai);
  var updateNilaiCount = 0;
  var essayBelum       = 0;

  for (var uid in submissionsData) {
    var uKey = safeKey(uid);
    if (!members[uKey]) continue;

    var sub   = submissionsData[uid];
    var score = parseFloat(sub.total_score) || 0;
    var ans   = _cbtParseJson(sub.answers_json, {});
    if (!ans._essayGraded && _cbtAdaEssay(bank, sub)) essayBelum++;
    fbPut("aqualearn/nilai/" + cKey + "/" + uKey + "/" + jKey, { jenis: jenisNilai, nilai: score });
    cacheRemove('paket_personal_' + safeCourseId + '_' + uid);
    updateNilaiCount++;
  }

  invalidateCourseCache(safeCourseId);

  return {
    success: true,
    message: "✅ Berhasil! " + updateNilaiCount + " nilai disinkronkan. (Kelas: " + safeCourseId + ")"
           + (essayBelum ? "<br>⚠️ " + essayBelum + " mahasiswa belum dinilai bagian essay/jawaban singkatnya — nilainya akan berubah setelah dinilai." : "")
  };
}

// ============================================================
// 14. Reset ujian mahasiswa (submission + session + log + quiz_track)
//     Data lama diarsipkan ke cbt_reset_log sebagai jejak audit.
// ============================================================
function resetUjianMahasiswaCBT(quizId, userId, courseId, token) {
  var dosen = _cbtWajibDosen(token);
  var count = 0;
  var subPath  = "aqualearn/cbt_submissions/" + quizId + "/" + userId;
  var sessPath = "aqualearn/cbt_sessions/"    + quizId + "/" + userId;
  var vioPath  = "aqualearn/cbt_violations/"  + quizId + "/" + userId;

  var sub  = fbGet(subPath);
  var sess = fbGet(sessPath);
  var vio  = fbGet(vioPath);

  if (sub || sess || vio) {
    fbPut("aqualearn/cbt_reset_log/" + quizId + "/" + userId + "/R" + Date.now(), {
      reset_at:   new Date().toISOString(),
      reset_by:   dosen.user_id || "-",
      submission: sub  ? JSON.stringify(sub)  : "",
      session:    sess ? JSON.stringify(sess) : "",
      violations: vio  ? JSON.stringify(vio)  : ""
    });
  }

  if (sub)  { fbDelete(subPath);  count++; }
  if (sess) { fbDelete(sessPath); count++; }
  if (vio)  { fbDelete(vioPath); }
  if (courseId && userId) {
    var trackPath = "aqualearn/quiz_track/" + safeKey(courseId) + "/" + safeKey(userId) + "/" + safeKey(quizId);
    if (fbGet(trackPath)) { fbDelete(trackPath); count++; }
    cacheRemove('paket_personal_' + String(courseId).trim() + '_' + String(userId).trim());
    invalidateCourseCache(courseId);
  }

  return count > 0
    ? { success: true,  message: "Data ujian berhasil direset!" }
    : { success: false, message: "Mahasiswa ini belum memiliki riwayat pengerjaan." };
}

// ============================================================
// 15. Hapus seluruh data sebuah kuis
// ============================================================
function hapusKuisDiBackend(quizId, token) {
  _cbtWajibDosen(token);
  if (!quizId) throw new Error("ID Kuis kosong, penghapusan dibatalkan.");
  fbDelete("aqualearn/cbt_questions/"   + quizId);
  fbDelete("aqualearn/cbt_sessions/"    + quizId);
  fbDelete("aqualearn/cbt_submissions/" + quizId);
  fbDelete("aqualearn/cbt_settings/"    + quizId);
  fbDelete("aqualearn/cbt_violations/"  + quizId);
  fbDelete("aqualearn/cbt_reset_log/"   + quizId);
  return { success: true, message: "Kuis beserta semua data berhasil dihapus." };
}

// ============================================================
// 16. Sistem keamanan — One-Time Token (mahasiswa membuka ujian dari LMS)
// ============================================================
function buatTokenSesiCbt(userObj) {
  var token     = Utilities.getUuid();
  var expiredMs = new Date().getTime() + (2 * 60 * 1000); // 2 menit
  fbPut("aqualearn/auth_tokens/" + token, { user: userObj, expired: expiredMs });
  return token;
}

function validasiDanGunakanToken(tokenInput) {
  var tokenData = fbGet("aqualearn/auth_tokens/" + tokenInput);
  if (!tokenData) {
    return { success: false, message: "Akses Ditolak: Token tidak valid atau sudah hangus." };
  }

  fbDelete("aqualearn/auth_tokens/" + tokenInput); // One-time: hapus segera

  if (new Date().getTime() > tokenData.expired) {
    return { success: false, message: "Token sudah kedaluwarsa. Silakan buka ulang dari LMS." };
  }

  return { success: true, user: tokenData.user };
}

// ============================================================
// NOTIFIKASI TELEGRAM
// ============================================================
function _kirimNotifTelegramCBT(quizId, deadlineStr) {
  try {
    var subData = fbGet("aqualearn/cbt_submissions/" + quizId);
    if (!subData) return false;

    var info      = _getJudulKuisDariQuiz(quizId);
    var judulKuis = info.judul;
    var courseId  = info.courseId;

    var scores = [];
    for (var uid in subData) {
      scores.push(parseFloat(subData[uid].total_score) || 0);
    }

    if (scores.length === 0) return false;

    var rataRata  = (scores.reduce(function(a, b) { return a + b; }, 0) / scores.length).toFixed(1);
    var tertinggi = Math.max.apply(null, scores);

    var dlFormatted = new Date(deadlineStr).toLocaleString('id-ID', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Makassar'
    }) + ' WITA';

    var baseUrl      = getScriptUrl();
    var dashboardUrl = baseUrl + "?page=cbt_dashboard&quizId=" + quizId;
    if (courseId) dashboardUrl += "&courseId=" + courseId;

    UrlFetchApp.fetch("https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method:      "POST",
      contentType: "application/json",
      payload:     JSON.stringify({
        chat_id:                  TELEGRAM_CHAT_ID,
        text:
          "🔔 <b>LAPORAN PENUTUPAN UJIAN / KUIS</b>\n"  +
          "📚 <b>" + judulKuis + "</b>\n\n"              +
          "⏳ <b>Deadline:</b> " + dlFormatted + "\n\n"  +
          "📊 <b>RINGKASAN HASIL:</b>\n"                 +
          "👥 <b>Mhs Submit:</b> " + scores.length + "\n"+
          "📈 <b>Rata-rata:</b> " + rataRata + "\n"      +
          "🏆 <b>Nilai Tertinggi:</b> " + tertinggi + "\n\n" +
          "<a href=\"" + dashboardUrl + "\">Buka Dashboard Analitik ➡️</a>",
        parse_mode:               "HTML",
        disable_web_page_preview: true
      })
    });

    return true;

  } catch(err) {
    Logger.log("Error Telegram: " + err.toString());
    return false;
  }
}

// ============================================================
// TRIGGER OTOMATIS — Finalisasi sesi kedaluwarsa, lalu cek deadline &
// kirim notif Telegram tiap jam
// ============================================================
function cekDanKirimNotifTelegramCBT() {
  try { finalisasiSemuaSesiCbtKedaluwarsa(); } catch (e) { Logger.log("[CBT Finalisasi] " + e); }

  var now        = new Date().getTime();
  var settings   = fbGet("aqualearn/cbt_settings") || {};
  var props      = PropertiesService.getScriptProperties();
  var sudahKirim = JSON.parse(props.getProperty('notifTelegramTerkirim') || '{}');

  for (var quizId in settings) {
    var deadlineStr = settings[quizId].deadline;
    if (!deadlineStr) continue;

    var deadlineMs = new Date(deadlineStr).getTime();
    if (isNaN(deadlineMs) || now <= deadlineMs || sudahKirim[quizId]) continue;

    var berhasil = _kirimNotifTelegramCBT(quizId, deadlineStr);
    if (berhasil) {
      sudahKirim[quizId] = new Date().toISOString();
      props.setProperty('notifTelegramTerkirim', JSON.stringify(sudahKirim));
    }
  }
}

// ============================================================
// SETUP — Jalankan sekali manual dari Editor setelah deployment
// ============================================================
function setProductionUrl() {
  PropertiesService.getScriptProperties().setProperty(
    'AQUALEARN_PRODUCTION_URL',
    'https://script.google.com/macros/s/AKfycbz_prmw-NdU4pf1u4dRFCdiiv6mFo1wT264RaZaSKbw3Eor4gmbWxgY9z1tnFgsnGD2sw/exec'
  );
  Logger.log('✅ Production URL tersimpan.');
}

function setupTriggerTelegramCBT() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'cekDanKirimNotifTelegramCBT') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('cekDanKirimNotifTelegramCBT').timeBased().everyHours(1).create();
  Logger.log('✅ Trigger Telegram berhasil dibuat!');
}

function tesKirimNotifTelegram() {
  var QUIZ_ID_TES  = "KUIS-1775231936601";
  var DEADLINE_TES = "2025-04-12T23:59:00+08:00";
  Logger.log("🚀 Memulai tes notifikasi Telegram...");
  Logger.log(
    _kirimNotifTelegramCBT(QUIZ_ID_TES, DEADLINE_TES)
      ? "✅ SUKSES" : "❌ GAGAL — Cek log di atas."
  );
}

// ============================================================
// 17. Ambil detail jawaban mahasiswa untuk drawer di dashboard
// ============================================================
function getDetailJawabanMahasiswa(quizId, userId, token) {
  _cbtWajibDosen(token);
  var soalData   = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var submitData = fbGet("aqualearn/cbt_submissions/" + quizId + "/" + userId);

  if (!submitData) {
    return { success: false, message: "Mahasiswa ini belum memiliki riwayat pengerjaan." };
  }

  var answersObj = _cbtParseJson(submitData.answers_json, {});
  var meta       = _cbtParseJson(submitData.meta_json, {}) || {};
  var flags      = _cbtToArray(_cbtParseJson(submitData.flags_json, []));
  var essayDet   = _cbtParseJson(submitData.essay_detail_json, {}) || {};
  var userData   = fbGet("aqualearn/users/" + userId) || {};
  var settings   = _cbtGetSettings(quizId);
  var ids        = _cbtAssignedIds(soalData, submitData, null);

  var questions = [];
  ids.forEach(function(qId) {
    var q = soalData[qId];
    if (!q) return;
    var type = _cbtQType(q);
    var m    = _cbtMeta(q);
    var isCorrect = null;
    if (type === "PG") {
      var ua = _cbtNorm(answersObj[qId]);
      isCorrect = !!ua && ua === _cbtNorm(q.correct_answer);
    }
    var mt = meta[qId] || {};
    questions.push({
      question_id:    qId,
      type:           type,
      text:           q.text           || "",
      options:        _cbtToArray(q.options),
      correct_answer: q.correct_answer || "",
      points:         q.points         || 0,
      image_url:      q.image_url      || "",
      user_answer:    answersObj[qId]  || "",
      is_correct:     isCorrect,
      excluded:       !!q.excluded,
      cpmk:           m.cpmk,
      bloom:          m.bloom,
      difficulty:     m.difficulty,
      time_seconds:   typeof mt.t === "number" ? mt.t : null,
      changes:        typeof mt.c === "number" ? mt.c : null,
      flagged:        flags.indexOf(qId) > -1,
      essay_score:    essayDet[qId] ? essayDet[qId].skor   : null,
      essay_reason:   essayDet[qId] ? essayDet[qId].alasan : "",
      essay_by:       essayDet[qId] ? essayDet[qId].oleh   : ""
    });
  });

  return {
    success:             true,
    userId:              userId,
    nama:                userData.nama_lengkap || userId,
    total_score:         submitData.total_score,
    timestamp:           submitData.timestamp  || "",
    violations:          submitData.violations || 0,
    events:              submitData.events     || 0,
    essay_feedback:      submitData.essay_feedback || "",
    essay_graded:        !!(answersObj._essayGraded),
    scoring_mode:        settings.scoring_mode,
    weight_pg:           settings.weight_pg,
    weight_essay:        settings.weight_essay,
    essay_earned:        submitData.essay_earned !== undefined ? submitData.essay_earned : null,
    duration_seconds:    submitData.duration_seconds || null,
    started_at:          submitData.started_at || "",
    late:                !!submitData.late,
    late_seconds:        submitData.late_seconds || 0,
    submit_reason:       submitData.submit_reason || "",
    integrity_agreed_at: submitData.integrity_agreed_at || "",
    questions:           questions
  };
}

// ============================================================
// 18. Ambil log detail pelanggaran & kejadian mahasiswa
// ============================================================
function getViolationLog(quizId, userId, token) {
  _cbtWajibDosen(token);
  var st = _cbtViolationStats(quizId, userId);
  var logArr = st.entries.map(function(v) {
    return {
      alasan: v.alasan || v.reason || "Tidak ada keterangan",
      kind:   v.kind === "event" ? "event" : "violation",
      ts:     v.ts || v.timestamp || v.time || v.server_ts || null
    };
  });
  return { success: true, violations: logArr, total: st.violations, events: st.events };
}

// ============================================================
// 19. BANK SOAL — daftar soal lengkap + pemeriksaan kualitas (dosen)
// ============================================================
function getCbtBankDosen(quizId, token) {
  _cbtWajibDosen(token);
  var bank     = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var raw      = fbGet("aqualearn/cbt_settings/" + quizId) || {};
  var settings = _cbtGetSettings(quizId, raw);
  var sessions = fbGet("aqualearn/cbt_sessions/" + quizId) || {};
  var subs     = fbGet("aqualearn/cbt_submissions/" + quizId) || {};

  var textCount = {};
  Object.keys(bank).forEach(function(id) {
    var key = _cbtNorm(bank[id].text).replace(/\s+/g, " ");
    textCount[key] = (textCount[key] || 0) + 1;
  });

  var questions = Object.keys(bank).sort().map(function(id) {
    var q = bank[id];
    var m = _cbtMeta(q);
    var options = _cbtToArray(q.options);
    return {
      id:             id,
      type:           m.type,
      text:           q.text || "",
      options:        options,
      correct_answer: q.correct_answer || "",
      points:         parseFloat(q.points) || 0,
      image_url:      q.image_url || "",
      cpmk:           m.cpmk,
      bloom:          m.bloom,
      difficulty:     m.difficulty,
      excluded:       !!q.excluded,
      hint:           q.hint || "",
      rationale:      q.rationale || "",
      issues:         _cbtCekKualitasSoal(q, m, options, textCount)
    };
  });

  return {
    success:     true,
    quizTitle:   _getJudulKuisDariQuiz(quizId).judul,
    questions:   questions,
    settings:    settings,
    has_settings_doc: Object.keys(raw).length > 0,
    stats: {
      sessions:    Object.keys(sessions).length,
      submissions: Object.keys(subs).length
    }
  };
}

function _cbtCekKualitasSoal(q, m, options, textCount) {
  var issues = [];
  function add(code, level, msg) { issues.push({ code: code, level: level, msg: msg }); }
  var normText = _cbtNorm(q.text).replace(/\s+/g, " ");

  if (!normText) add("no_text", "error", "Teks soal kosong.");
  if (textCount[normText] > 1) add("duplicate", "warn", "Teks soal sama dengan soal lain di bank.");

  if (m.type === "PG") {
    var key = _cbtNorm(q.correct_answer);
    var normOpts = options.map(_cbtNorm);
    if (options.length < 2) add("few_options", "error", "Opsi jawaban kurang dari 2.");
    else if (options.length < 4) add("few_options", "warn", "Hanya " + options.length + " opsi (disarankan 4).");
    if (!key) add("no_key", "error", "Kunci jawaban kosong.");
    else if (normOpts.indexOf(key) === -1) add("key_mismatch", "error", "Kunci jawaban tidak cocok dengan opsi mana pun.");
    var dup = normOpts.filter(function(o, i) { return o && normOpts.indexOf(o) !== i; });
    if (dup.length) add("dup_options", "error", "Ada opsi dengan teks yang sama.");
    options.forEach(function(o) {
      if (_cbtIsLetterRefOption(o)) {
        add("letter_ref", "error", "Opsi \"" + _cbtStr(o).slice(0, 40) + "\" merujuk huruf opsi lain — tidak valid saat opsi diacak. Tulis ulang secara eksplisit.");
      } else if (_cbtIsPinnedOption(o)) {
        add("pinned", "info", "Opsi \"" + _cbtStr(o).slice(0, 40) + "\" otomatis dikunci di posisi bawah. Sebaiknya dihindari.");
      }
    });
  } else {
    if (!_cbtStr(q.correct_answer).trim()) add("no_rubric", "error", "Rubrik jawaban kosong (dibutuhkan untuk penilaian).");
  }

  if (!(parseFloat(q.points) > 0)) add("no_points", "warn", "Poin soal 0.");
  var kurang = [];
  if (!m.cpmk)       kurang.push("CPMK");
  if (!m.bloom)      kurang.push("level Bloom");
  if (!m.difficulty) kurang.push("tingkat kesulitan");
  if (kurang.length) add("no_meta", "warn", "Belum diisi: " + kurang.join(", ") + ".");
  if (q.excluded)    add("excluded", "info", "Soal dianulir (tidak diberikan & tidak dihitung).");
  return issues;
}

// ============================================================
// 20. BANK SOAL — perbarui metadata/kunci/poin beberapa soal sekaligus
//     updates = { qId: { cpmk, bloom, difficulty, points, correct_answer, excluded } }
// ============================================================
function updateCbtQuestionMeta(quizId, updates, token) {
  _cbtWajibDosen(token);
  if (!quizId || !updates || typeof updates !== "object") return { success: false, message: "Data tidak valid." };
  var bank  = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var patch = {};
  var n = 0, errors = [];

  Object.keys(updates).forEach(function(qId) {
    var q = bank[qId];
    var u = updates[qId] || {};
    if (!q) { errors.push(qId + ": soal tidak ditemukan"); return; }
    var changed = false;
    if (u.cpmk !== undefined)       { patch[qId + "/cpmk"]       = _cbtStr(u.cpmk).trim().slice(0, 60); changed = true; }
    if (u.bloom !== undefined)      { patch[qId + "/bloom"]      = _cbtNormBloom(u.bloom);              changed = true; }
    if (u.difficulty !== undefined) { patch[qId + "/difficulty"] = _cbtNormDifficulty(u.difficulty);    changed = true; }
    if (u.points !== undefined) {
      var p = parseFloat(u.points);
      if (isNaN(p) || p < 0) { errors.push(qId + ": poin tidak valid"); }
      else { patch[qId + "/points"] = _cbtRound2(p); changed = true; }
    }
    if (u.excluded !== undefined) { patch[qId + "/excluded"] = !!u.excluded; changed = true; }
    if (u.correct_answer !== undefined && _cbtQType(q) === "PG") {
      var opts = _cbtToArray(q.options);
      var idx  = opts.map(_cbtNorm).indexOf(_cbtNorm(u.correct_answer));
      if (idx === -1) errors.push(qId + ": kunci harus salah satu opsi");
      else { patch[qId + "/correct_answer"] = opts[idx]; changed = true; }
    }
    if (changed) n++;
  });

  if (n) fbPatch("aqualearn/cbt_questions/" + quizId, patch);
  return {
    success: errors.length === 0,
    updated: n,
    message: n + " soal diperbarui." + (errors.length ? " Gagal: " + errors.join("; ") : "")
  };
}

// ============================================================
// 21. PENGATURAN UJIAN LENGKAP (dashboard dosen)
// ============================================================
function saveCbtExamSettings(quizId, s, token) {
  _cbtWajibDosen(token);
  if (!quizId || !s) return { success: false, message: "Data pengaturan tidak lengkap." };

  var raw      = fbGet("aqualearn/cbt_settings/" + quizId) || {};
  var bank     = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var errors = [], warnings = [], clean = {};

  // Waktu
  clean.open_at  = _cbtStr(s.open_at).trim();
  clean.deadline = _cbtStr(s.deadline).trim();
  if (clean.open_at  && !_cbtParseTime(clean.open_at))  errors.push("Format waktu buka tidak valid.");
  if (clean.deadline && !_cbtParseTime(clean.deadline)) errors.push("Format deadline tidak valid.");
  if (clean.open_at && clean.deadline && _cbtParseTime(clean.open_at) >= _cbtParseTime(clean.deadline)) {
    errors.push("Waktu buka harus sebelum deadline.");
  }
  clean.duration_minutes = parseInt(s.duration_minutes, 10) || 0;
  if (clean.duration_minutes < 0 || clean.duration_minutes > 600) errors.push("Durasi harus 0–600 menit.");
  if (clean.open_at && clean.deadline && clean.duration_minutes) {
    var jendela = (_cbtParseTime(clean.deadline) - _cbtParseTime(clean.open_at)) / 60000;
    if (jendela < clean.duration_minutes) {
      warnings.push("Jendela ujian (" + Math.round(jendela) + " menit) lebih pendek dari durasi pengerjaan.");
    }
  }

  // Tampilan & navigasi
  clean.display_mode = s.display_mode === "all" ? "all" : "single";
  clean.allow_back   = s.allow_back !== false;

  // Penilaian & rilis
  clean.scoring_mode = s.scoring_mode === "weighted" ? "weighted" : "points";
  clean.weight_pg    = Number(s.weight_pg);
  clean.weight_essay = Number(s.weight_essay);
  if (isNaN(clean.weight_pg))    clean.weight_pg = 85;
  if (isNaN(clean.weight_essay)) clean.weight_essay = 15;
  if (clean.scoring_mode === "weighted" && Math.abs(clean.weight_pg + clean.weight_essay - 100) > 0.001) {
    errors.push("Bobot PG + bobot jawaban singkat harus 100%.");
  }
  clean.result_release   = ["after_deadline", "immediate", "manual"].indexOf(s.result_release) > -1 ? s.result_release : "after_deadline";
  clean.results_released = !!s.results_released;
  if (clean.result_release === "after_deadline" && !clean.deadline) {
    warnings.push("Rilis nilai 'setelah deadline' tetapi deadline kosong — nilai baru terlihat setelah Anda merilis manual.");
  }

  // Integritas & anti-cheat
  clean.require_integrity = s.require_integrity !== false;
  clean.integrity_text    = _cbtStr(s.integrity_text).trim().slice(0, 3000) || CBT_DEFAULT_INTEGRITY_TEXT;
  clean.max_violations    = Math.max(0, Math.min(50, parseInt(s.max_violations, 10) || 0));

  // Bank soal & kisi-kisi
  clean.blueprint_enabled = !!s.blueprint_enabled;
  clean.blueprint = _cbtNormalizeBlueprint(s.blueprint || []).filter(function(r) { return r.count > 0; });
  if (clean.blueprint_enabled) {
    if (!clean.blueprint.length) errors.push("Kisi-kisi aktif tetapi belum ada jatah soal.");
    var val = _cbtValidateBlueprint(bank, _cbtGetSettings(quizId, clean));
    val.problems.forEach(function(p) {
      errors.push("Bank soal kurang untuk [" + p.label + "]: butuh " + p.need + ", tersedia " + p.available + ".");
    });
  }

  if (errors.length) return { success: false, message: errors.join("\n"), errors: errors };

  if (!raw.seed_salt) clean.seed_salt = Utilities.getUuid().slice(0, 8);

  var oldBp = JSON.stringify(_cbtNormalizeBlueprint(raw.blueprint || [])) + "|" + !!raw.blueprint_enabled;
  var newBp = JSON.stringify(clean.blueprint) + "|" + clean.blueprint_enabled;
  if (oldBp !== newBp) {
    var nSesi = Object.keys(fbGet("aqualearn/cbt_sessions/" + quizId) || {}).length;
    if (nSesi) warnings.push(nSesi + " mahasiswa sudah memulai ujian. Perubahan kisi-kisi hanya berlaku untuk mahasiswa yang belum mulai.");
  }

  // Firebase menghapus field bernilai array kosong; set eksplisit agar kisi-kisi lama terhapus
  if (!clean.blueprint.length) clean.blueprint = null;

  fbPatch("aqualearn/cbt_settings/" + quizId, clean);
  return { success: true, message: "Pengaturan ujian disimpan.", warnings: warnings };
}

/** Rilis / tarik nilai secara manual. */
function setRilisNilaiCbt(quizId, released, token) {
  _cbtWajibDosen(token);
  fbPatch("aqualearn/cbt_settings/" + quizId, { results_released: !!released });
  return { success: true, message: released ? "Nilai dirilis ke mahasiswa." : "Rilis nilai ditarik." };
}

/** Hitung ulang nilai semua mahasiswa (setelah kunci/poin/bobot/anulir diubah). */
function hitungUlangSkorCbt(quizId, token) {
  _cbtWajibDosen(token);
  var settings = _cbtGetSettings(quizId);
  var bank     = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var subs     = fbGet("aqualearn/cbt_submissions/" + quizId) || {};
  var patch = {}, n = 0, berubah = 0;

  Object.keys(subs).forEach(function(uid) {
    var sub     = subs[uid];
    var answers = _cbtParseJson(sub.answers_json, {});
    var ids     = _cbtAssignedIds(bank, sub, null);
    var parts   = _cbtHitungSkor(bank, ids, answers);
    var essayE  = _cbtEssayEarnedLegacy(sub, bank, parts);
    var detail  = _cbtParseJson(sub.essay_detail_json, null);
    if (detail) {
      essayE = 0;
      ids.forEach(function(id) {
        if (detail[id] && bank[id] && !bank[id].excluded) essayE += parseFloat(detail[id].skor) || 0;
      });
      essayE = _cbtRound2(essayE);
    }
    var total = _cbtSkorAkhir(parts, settings, essayE);
    if (Math.abs((parseFloat(sub.total_score) || 0) - total) > 0.001) berubah++;
    patch[uid + "/total_score"]  = total;
    patch[uid + "/pg_earned"]    = parts.pg_earned;
    patch[uid + "/pg_max"]       = parts.pg_max;
    patch[uid + "/pg_correct"]   = parts.pg_correct;
    patch[uid + "/pg_count"]     = parts.pg_count;
    patch[uid + "/essay_max"]    = parts.essay_max;
    patch[uid + "/essay_count"]  = parts.essay_count;
    patch[uid + "/essay_earned"] = essayE;
    patch[uid + "/scoring_mode"] = settings.scoring_mode;
    if (!sub.question_ids) patch[uid + "/question_ids"] = ids;
    n++;
  });

  if (n) fbPatch("aqualearn/cbt_submissions/" + quizId, patch);
  return { success: true, message: n + " nilai dihitung ulang (" + berubah + " berubah). Jangan lupa Submit Nilai ke LMS lagi jika sudah pernah dikirim." };
}

/** Finalisasi manual sesi kedaluwarsa satu kuis (tombol di dashboard). */
function finalisasiSesiCbtDosen(quizId, token) {
  _cbtWajibDosen(token);
  var n = _cbtFinalisasiKuis(quizId);
  return { success: true, count: n, message: n ? n + " sesi kedaluwarsa dikumpulkan otomatis dari draf terakhir." : "Tidak ada sesi kedaluwarsa." };
}

// ============================================================
// 22. ANALISIS BUTIR SOAL
// ------------------------------------------------------------
// - p      : tingkat kesukaran (proporsi benar; tidak menjawab = salah)
// - D      : daya pembeda (p kelompok atas 27% − p kelompok bawah 27%)
// - r_pbis : korelasi point-biserial terkoreksi (butir vs skor sisa PG)
// - distraktor: proporsi pemilih tiap opsi; < 5% = tidak berfungsi
// - median waktu respons per butir
// - KR-20 hanya bila semua mahasiswa menerima set soal PG yang sama
// ============================================================
function getCbtItemAnalysis(quizId, token) {
  _cbtWajibDosen(token);
  var bank = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var subs = fbGet("aqualearn/cbt_submissions/" + quizId) || {};
  var settings = _cbtGetSettings(quizId);

  // ── Data per mahasiswa ──
  var students = [];
  Object.keys(subs).forEach(function(uid) {
    var sub     = subs[uid];
    var answers = _cbtParseJson(sub.answers_json, {});
    var meta    = _cbtParseJson(sub.meta_json, {}) || {};
    var essayD  = _cbtParseJson(sub.essay_detail_json, {}) || {};
    var ids     = _cbtAssignedIds(bank, sub, null).filter(function(id) { return bank[id]; });
    var pgIds   = ids.filter(function(id) { return _cbtQType(bank[id]) === "PG" && !bank[id].excluded; });
    var correct = {};
    var nc = 0;
    pgIds.forEach(function(id) {
      var ua = _cbtNorm(answers[id]);
      var ok = !!ua && ua === _cbtNorm(bank[id].correct_answer);
      correct[id] = ok ? 1 : 0;
      nc += correct[id];
    });
    students.push({
      uid: uid, ids: ids, pgIds: pgIds, answers: answers, meta: meta, essayD: essayD,
      correct: correct, nCorrect: nc, nPg: pgIds.length,
      prop: pgIds.length ? nc / pgIds.length : 0,
      total: parseFloat(sub.total_score) || 0,
      duration: sub.duration_seconds || null
    });
  });

  var N = students.length;
  var result = {
    success: true, n_students: N, scoring_mode: settings.scoring_mode,
    blueprint_active: _cbtBlueprintActive(settings),
    items: [], essay_items: [], by_cpmk: [], by_bloom: [], by_difficulty: [],
    summary: {}, warnings: []
  };
  if (!N) {
    result.warnings.push("Belum ada mahasiswa yang mengumpulkan.");
    return result;
  }
  if (N < 20) result.warnings.push("Jumlah peserta " + N + " (< 20): interpretasi indeks butir perlu hati-hati.");

  // ── Ringkasan nilai ──
  var totals = students.map(function(s) { return s.total; });
  var durs   = students.map(function(s) { return s.duration; }).filter(function(x) { return x > 0; });
  result.summary = {
    mean:   _cbtRound2(_cbtMean(totals)),
    sd:     _cbtRound2(_cbtSd(totals) || 0),
    median: _cbtRound2(_cbtMedian(totals)),
    min:    Math.min.apply(null, totals),
    max:    Math.max.apply(null, totals),
    median_duration_sec: durs.length ? Math.round(_cbtMedian(durs)) : null,
    kr20: null, kr20_note: ""
  };

  // ── Analisis per butir PG ──
  var itemStats = {};
  Object.keys(bank).sort().forEach(function(id) {
    var q = bank[id];
    if (_cbtQType(q) !== "PG") return;
    var rec = students.filter(function(s) { return s.ids.indexOf(id) > -1; });
    if (!rec.length) return;
    var key  = _cbtNorm(q.correct_answer);
    var opts = _cbtToArray(q.options);
    var n    = rec.length;

    var itemVec = [], restVec = [];
    rec.forEach(function(s) {
      var ua = _cbtNorm(s.answers[id]);
      var c  = (ua && ua === key) ? 1 : 0;
      itemVec.push(c);
      var restN = s.nPg - (q.excluded ? 0 : 1);
      var restC = s.nCorrect - (q.excluded ? 0 : (s.correct[id] || 0));
      restVec.push(restN > 0 ? restC / restN : 0);
    });
    var nCorrect = itemVec.reduce(function(a, b) { return a + b; }, 0);
    var p = nCorrect / n;

    // Kelompok atas/bawah 27% berdasarkan proporsi benar PG
    var sorted = rec.slice().sort(function(a, b) { return b.prop - a.prop; });
    var k = Math.max(1, Math.round(0.27 * n));
    var D = null, upper = [], lower = [];
    if (n >= 4) {
      upper = sorted.slice(0, k);
      lower = sorted.slice(n - k);
      var pU = upper.filter(function(s) { return _cbtNorm(s.answers[id]) === key && key; }).length / k;
      var pL = lower.filter(function(s) { return _cbtNorm(s.answers[id]) === key && key; }).length / k;
      D = pU - pL;
    }
    var rpb = _cbtPearson(itemVec, restVec);

    // Distraktor
    var optStats = opts.map(function(o) {
      var no = _cbtNorm(o);
      var cnt = rec.filter(function(s) { return _cbtNorm(s.answers[id]) === no; }).length;
      return {
        text: o, is_key: no === key, count: cnt, pct: cnt / n,
        upper: upper.filter(function(s) { return _cbtNorm(s.answers[id]) === no; }).length,
        lower: lower.filter(function(s) { return _cbtNorm(s.answers[id]) === no; }).length
      };
    });
    var blank = rec.filter(function(s) { return !_cbtNorm(s.answers[id]); }).length;
    var nonFunc = optStats.filter(function(o) { return !o.is_key && o.pct < 0.05; }).length;
    var badDistr = optStats.filter(function(o) { return !o.is_key && upper.length && o.upper > o.lower; }).length;

    var times = rec.map(function(s) { var m = s.meta[id]; return m && typeof m.t === "number" ? m.t : null; })
                   .filter(function(x) { return x !== null && x > 0; });

    var m = _cbtMeta(q);
    var pLabel = p > 0.9 ? "Sangat mudah" : p > 0.7 ? "Mudah" : p >= 0.3 ? "Sedang" : p >= 0.15 ? "Sulit" : "Sangat sulit";
    var dLabel = D === null ? "-" : D < 0 ? "Negatif" : D < 0.2 ? "Jelek" : D < 0.3 ? "Cukup" : D < 0.4 ? "Baik" : "Sangat baik";
    var rec_ = [];
    if ((D !== null && D < 0) || (rpb !== null && rpb < 0)) rec_.push("Periksa kunci jawaban (daya beda negatif)");
    else if (D !== null && D < 0.2) rec_.push("Revisi butir (daya beda rendah)");
    if (p > 0.9) rec_.push("Terlalu mudah");
    if (p < 0.15) rec_.push("Terlalu sulit / cek kunci");
    if (nonFunc >= 2) rec_.push("Perbaiki distraktor (" + nonFunc + " tidak berfungsi)");
    if (badDistr) rec_.push("Ada distraktor yang lebih banyak dipilih kelompok atas");
    var tagMismatch = (m.difficulty === "mudah" && p < 0.3) || (m.difficulty === "sulit" && p > 0.8);
    if (tagMismatch) rec_.push("Label kesulitan (" + m.difficulty + ") tidak sesuai data");

    var item = {
      id: id, text: q.text || "", cpmk: m.cpmk, bloom: m.bloom, difficulty: m.difficulty,
      excluded: !!q.excluded, n: n, p: _cbtRound3(p), p_label: pLabel,
      D: D === null ? null : _cbtRound3(D), D_label: dLabel,
      rpbis: rpb === null ? null : _cbtRound3(rpb),
      options: optStats.map(function(o) {
        return { text: o.text, is_key: o.is_key, count: o.count, pct: _cbtRound3(o.pct), upper: o.upper, lower: o.lower,
                 non_functioning: !o.is_key && o.pct < 0.05 };
      }),
      blank: blank,
      median_time: times.length ? Math.round(_cbtMedian(times)) : null,
      recommendations: rec_,
      needs_review: rec_.length > 0
    };
    result.items.push(item);
    itemStats[id] = item;
  });

  // ── Essay / jawaban singkat ──
  Object.keys(bank).sort().forEach(function(id) {
    var q = bank[id];
    if (_cbtQType(q) !== "ESSAY") return;
    var rec = students.filter(function(s) { return s.ids.indexOf(id) > -1; });
    if (!rec.length) return;
    var maxP = parseFloat(q.points) || 0;
    var scores = rec.map(function(s) { return s.essayD[id] ? parseFloat(s.essayD[id].skor) : null; })
                    .filter(function(x) { return x !== null && !isNaN(x); });
    var times = rec.map(function(s) { var mt = s.meta[id]; return mt && typeof mt.t === "number" ? mt.t : null; })
                   .filter(function(x) { return x !== null && x > 0; });
    var mm = _cbtMeta(q);
    result.essay_items.push({
      id: id, text: q.text || "", cpmk: mm.cpmk, bloom: mm.bloom, difficulty: mm.difficulty,
      n: rec.length, graded: scores.length, max: maxP,
      mean_pct: (scores.length && maxP > 0) ? _cbtRound3(_cbtMean(scores) / maxP) : null,
      blank: rec.filter(function(s) { return !_cbtStr(s.answers[id]).trim(); }).length,
      median_time: times.length ? Math.round(_cbtMedian(times)) : null
    });
  });

  // ── Rekap per CPMK / Bloom / kesulitan (PG) ──
  function rekap(field) {
    var groups = {};
    result.items.forEach(function(it) {
      if (it.excluded) return;
      var g = it[field] || "(kosong)";
      groups[g] = groups[g] || { name: g, items: [], ids: {} };
      groups[g].items.push(it);
      groups[g].ids[it.id] = true;
    });
    return Object.keys(groups).sort().map(function(g) {
      var G = groups[g];
      var mastery = [];
      students.forEach(function(s) {
        var ids = s.pgIds.filter(function(id) { return G.ids[id]; });
        if (!ids.length) return;
        var c = ids.reduce(function(acc, id) { return acc + (s.correct[id] || 0); }, 0);
        mastery.push(c / ids.length);
      });
      var Ds = G.items.map(function(it) { return it.D; }).filter(function(x) { return x !== null; });
      return {
        name: g, n_items: G.items.length,
        mean_p: _cbtRound3(_cbtMean(G.items.map(function(it) { return it.p; }))),
        mean_D: Ds.length ? _cbtRound3(_cbtMean(Ds)) : null,
        mastery: mastery.length ? _cbtRound3(_cbtMean(mastery)) : null,
        mastery_ge_60: mastery.length ? _cbtRound3(mastery.filter(function(x) { return x >= 0.6; }).length / mastery.length) : null
      };
    });
  }
  result.by_cpmk       = rekap("cpmk");
  result.by_bloom      = rekap("bloom");
  result.by_difficulty = rekap("difficulty");

  // ── KR-20 (hanya jika set soal PG identik untuk semua mahasiswa) ──
  var sig0 = students[0].pgIds.slice().sort().join("|");
  var sama = students.every(function(s) { return s.pgIds.slice().sort().join("|") === sig0; });
  var kItems = students[0].pgIds.length;
  if (!sama) {
    result.summary.kr20_note = "Tidak dihitung: setiap mahasiswa menerima set soal berbeda (bank soal). Gunakan r_pbis per butir.";
  } else if (kItems < 2 || N < 5) {
    result.summary.kr20_note = "Tidak dihitung: butir atau peserta terlalu sedikit.";
  } else {
    var sumPQ = 0;
    students[0].pgIds.forEach(function(id) {
      var p = students.reduce(function(a, s) { return a + (s.correct[id] || 0); }, 0) / N;
      sumPQ += p * (1 - p);
    });
    var tot = students.map(function(s) { return s.nCorrect; });
    var mu  = _cbtMean(tot);
    var v   = tot.reduce(function(a, x) { return a + (x - mu) * (x - mu); }, 0) / N;
    if (v > 0) {
      var kr = (kItems / (kItems - 1)) * (1 - sumPQ / v);
      result.summary.kr20 = _cbtRound3(kr);
      result.summary.kr20_note = kr >= 0.8 ? "Reliabilitas tinggi" : kr >= 0.7 ? "Reliabilitas memadai" : kr >= 0.6 ? "Reliabilitas cukup (perlu perbaikan butir)" : "Reliabilitas rendah";
    } else {
      result.summary.kr20_note = "Tidak dihitung: variasi skor nol.";
    }
  }

  var perluTinjau = result.items.filter(function(it) { return it.needs_review; }).length;
  if (perluTinjau) result.warnings.push(perluTinjau + " butir PG perlu ditinjau.");
  return result;
}

function _cbtRound3(x) { return x === null || x === undefined ? null : Math.round(x * 1000) / 1000; }

// ============================================================
// 23. LAPORAN INTEGRITAS
// ------------------------------------------------------------
// Indikator untuk ditinjau / klarifikasi lisan — BUKAN bukti kecurangan.
// - Pola jawaban salah identik antarpasangan dibanding harapan acak
//   (berdasarkan sebaran pilihan jawaban salah di kelas; uji Poisson)
// - Respons sangat cepat
// - Pelanggaran, kejadian, keterlambatan, persetujuan integritas
// ============================================================
function getCbtIntegrityReport(quizId, token) {
  _cbtWajibDosen(token);
  var bank  = fbGet("aqualearn/cbt_questions/" + quizId) || {};
  var subs  = fbGet("aqualearn/cbt_submissions/" + quizId) || {};
  var users = fbGet("aqualearn/users") || {};

  var S = Object.keys(subs).map(function(uid) {
    var sub = subs[uid];
    var ids = _cbtAssignedIds(bank, sub, null).filter(function(id) {
      return bank[id] && !bank[id].excluded && _cbtQType(bank[id]) === "PG";
    });
    var set = {};
    ids.forEach(function(id) { set[id] = true; });
    return {
      uid: uid, nama: (users[uid] && users[uid].nama_lengkap) || uid,
      answers: _cbtParseJson(sub.answers_json, {}), meta: _cbtParseJson(sub.meta_json, {}) || {},
      ids: ids, set: set, sub: sub
    };
  });

  // Sebaran jawaban salah per butir
  var dist = {};
  S.forEach(function(s) {
    s.ids.forEach(function(id) {
      var ua = _cbtNorm(s.answers[id]);
      var key = _cbtNorm(bank[id].correct_answer);
      if (!ua || ua === key) return;
      dist[id] = dist[id] || { total: 0, opt: {} };
      dist[id].total++;
      dist[id].opt[ua] = (dist[id].opt[ua] || 0) + 1;
    });
  });
  var pSameWrong = {};
  Object.keys(dist).forEach(function(id) {
    var d = dist[id], sum = 0;
    Object.keys(d.opt).forEach(function(o) { var pr = d.opt[o] / d.total; sum += pr * pr; });
    pSameWrong[id] = sum;
  });

  // ── Pasangan ──
  var pairs = [];
  var nPairs = S.length * (S.length - 1) / 2;
  for (var i = 0; i < S.length; i++) {
    for (var j = i + 1; j < S.length; j++) {
      var a = S[i], b = S[j];
      var common = 0, bothAns = 0, identical = 0, bothWrong = 0, iwa = 0, lambda = 0;
      for (var x = 0; x < a.ids.length; x++) {
        var id = a.ids[x];
        if (!b.set[id]) continue;
        common++;
        var ua = _cbtNorm(a.answers[id]), ub = _cbtNorm(b.answers[id]);
        if (!ua || !ub) continue;
        bothAns++;
        if (ua === ub) identical++;
        var key = _cbtNorm(bank[id].correct_answer);
        if (ua !== key && ub !== key) {
          bothWrong++;
          lambda += pSameWrong[id] || 0;
          if (ua === ub) iwa++;
        }
      }
      if (iwa < 3) continue;
      var pval = _cbtPoissonTail(iwa, lambda);
      var level = (iwa >= 4 && pval < 0.05 / Math.max(1, nPairs)) ? "tinggi"
                : (pval < 0.001) ? "sedang" : "";
      if (!level) continue;
      var ta = _cbtParseTime(a.sub.timestamp), tb = _cbtParseTime(b.sub.timestamp);
      pairs.push({
        a: a.uid, a_nama: a.nama, b: b.uid, b_nama: b.nama,
        common: common, both_answered: bothAns, identical: identical,
        identical_pct: bothAns ? _cbtRound3(identical / bothAns) : null,
        both_wrong: bothWrong, identical_wrong: iwa, expected: _cbtRound2(lambda),
        p_value: pval, level: level,
        submit_gap_min: (ta && tb) ? Math.round(Math.abs(ta - tb) / 60000) : null
      });
    }
  }
  pairs.sort(function(p, q) { return p.p_value - q.p_value; });

  // ── Per mahasiswa ──
  var durs = S.map(function(s) { return s.sub.duration_seconds; }).filter(function(x) { return x > 0; });
  var medDur = _cbtMedian(durs);
  var students = S.map(function(s) {
    var fast = 0, fastCorrect = 0, timed = 0;
    s.ids.forEach(function(id) {
      var mt = s.meta[id];
      var ua = _cbtNorm(s.answers[id]);
      if (!mt || typeof mt.t !== "number" || !ua) return;
      timed++;
      if (mt.t < CBT_FAST_RESPONSE_SEC) {
        fast++;
        if (ua === _cbtNorm(bank[id].correct_answer)) fastCorrect++;
      }
    });
    var dur = s.sub.duration_seconds || null;
    var flags = [];
    if (fast >= Math.max(5, Math.ceil(0.15 * s.ids.length))) {
      flags.push(fast + " soal dijawab < " + CBT_FAST_RESPONSE_SEC + " detik (" + Math.round(fast ? fastCorrect / fast * 100 : 0) + "% benar)");
    }
    if (dur && medDur && dur < 0.3 * medDur && (parseFloat(s.sub.total_score) || 0) >= 70) {
      flags.push("Durasi sangat singkat (" + Math.round(dur / 60) + " menit) dengan nilai tinggi");
    }
    if ((s.sub.violations || 0) > 0) flags.push((s.sub.violations || 0) + " pelanggaran tercatat");
    if (s.sub.late) flags.push("Submit terlambat " + Math.round((s.sub.late_seconds || 0) / 60) + " menit");
    if (s.sub.started_at && !s.sub.integrity_agreed_at) flags.push("Tidak ada catatan persetujuan integritas");
    var inPair = pairs.filter(function(p) { return p.a === s.uid || p.b === s.uid; }).length;
    if (inPair) flags.push("Muncul di " + inPair + " pasangan pola jawaban mirip");
    return {
      uid: s.uid, nama: s.nama, score: s.sub.total_score,
      duration_seconds: dur, fast: fast, fast_correct: fastCorrect, timed: timed,
      violations: s.sub.violations || 0, events: s.sub.events || 0,
      late: !!s.sub.late, late_seconds: s.sub.late_seconds || 0,
      submit_reason: s.sub.submit_reason || "",
      integrity_agreed: !!s.sub.integrity_agreed_at,
      flags: flags
    };
  });
  students.sort(function(a, b) { return b.flags.length - a.flags.length; });

  return {
    success: true,
    n_students: S.length,
    n_pairs_checked: nPairs,
    median_duration_sec: medDur ? Math.round(medDur) : null,
    pairs: pairs.slice(0, 50),
    students: students,
    note: "Indikator ini hanya menandai pola yang tidak biasa untuk ditinjau. " +
          "Jangan menjadikannya satu-satunya bukti kecurangan; lakukan klarifikasi lisan bila perlu."
  };
}

// ============================================================
// REPAIR — Reset data essay yang gagal di-grade AI
// Jalankan sekali dari Apps Script Editor: Run > perbaikiEssayGagal
// ============================================================
function perbaikiEssayGagal() {
  var quizId  = "KUIS-1779721948566";
  var targets = ["2213521053", "2213521099"];
  var hasil   = [];
  var settings = _cbtGetSettings(quizId);
  var soalData = fbGet("aqualearn/cbt_questions/" + quizId) || {};

  targets.forEach(function(userId) {
    var path    = "aqualearn/cbt_submissions/" + quizId + "/" + userId;
    var sub     = fbGet(path);

    if (!sub) {
      hasil.push("❌ " + userId + ": Data submission tidak ditemukan.");
      return;
    }

    // ── 1. Normalkan answers_json → selalu string, tanpa _essayGraded ──
    var answersObj = {};
    if (typeof sub.answers_json === "string") {
      try { answersObj = JSON.parse(sub.answers_json); } catch(e) { answersObj = {}; }
    } else if (typeof sub.answers_json === "object" && sub.answers_json !== null) {
      answersObj = sub.answers_json;
    }
    delete answersObj["_essayGraded"];

    // ── 2. Hitung ulang skor PG saja (essay di-reset ke 0 sampai AI jalan ulang) ──
    var ids   = _cbtAssignedIds(soalData, sub, null);
    var parts = _cbtHitungSkor(soalData, ids, answersObj);
    var pgScore = _cbtSkorAkhir(parts, settings, 0);

    fbPatch(path, {
      answers_json:      JSON.stringify(answersObj),
      essay_feedback:    "",
      essay_detail_json: "",
      essay_earned:      0,
      total_score:       pgScore
    });

    hasil.push("✅ " + userId + " — diperbaiki. total_score sementara: " + pgScore);
  });

  Logger.log("\n=== HASIL REPAIR ===\n" + hasil.join("\n"));
  Logger.log("\n✅ Selesai. Sekarang buka Dashboard CBT dan klik '🤖 Nilai Essay' untuk menjalankan ulang AI grading.");
}
