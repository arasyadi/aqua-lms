// ============================================================
// FILE: firebase_backend.gs
// Pengganti database.gs — semua operasi kini ke Firebase
// ============================================================

var FB_URL = "FB RTDB";
var FB_SECRET = "FB SECRET";

// ══════════════════════════════════════════════
// FIREBASE REST HELPERS — v4 (+ Auth Secret)
// ══════════════════════════════════════════════

/** Sanitasi URL + tambahkan auth token */
function _fbUrl(path) {
  var base  = String(FB_URL).replace(/\/+$/, '');
  var clean = String(path).replace(/^\/+/, '');
  return base + '/' + clean + '.json?auth=' + FB_SECRET;
}

function fbGet(path) {
  var res = UrlFetchApp.fetch(_fbUrl(path), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  var text = res.getContentText();
  return text === 'null' ? null : JSON.parse(text);
}

function fbGetFiltered(path, filterField, filterValue) {
  // Gunakan & bukan ? karena _fbUrl sudah punya ?auth=
  var query = '&orderBy=' + encodeURIComponent('"' + filterField + '"') +
              '&equalTo=' + encodeURIComponent('"' + filterValue + '"');

  var res = UrlFetchApp.fetch(_fbUrl(path) + query, { muteHttpExceptions: true });

  if (res.getResponseCode() === 200) {
    var text = res.getContentText();
    return text === 'null' ? null : JSON.parse(text);
  }

  // Fallback manual filter
  var allData = fbGet(path);
  if (!allData) return null;

  var result = {};
  Object.keys(allData).forEach(function(key) {
    if (allData[key] && allData[key][filterField] === filterValue) {
      result[key] = allData[key];
    }
  });

  return Object.keys(result).length > 0 ? result : null;
}

function fbPut(path, data) {
  UrlFetchApp.fetch(_fbUrl(path), {
    method: 'put', contentType: 'application/json',
    payload: JSON.stringify(data), muteHttpExceptions: true
  });
}

function fbPatch(path, data) {
  UrlFetchApp.fetch(_fbUrl(path), {
    method: 'patch', contentType: 'application/json',
    payload: JSON.stringify(data), muteHttpExceptions: true
  });
}

function fbDelete(path) {
  UrlFetchApp.fetch(_fbUrl(path), { method: 'delete', muteHttpExceptions: true });
}

function safeKey(str) {
  return String(str).replace(/[.#$\[\]\/ ]/g, "_");
}

function safeJenisNilai(str) {
  return String(str).replace(/[.#$\[\]\/ ]/g, "_");
}

// ══════════════════════════════════════════════
// AUTH & SESSION
// ══════════════════════════════════════════════

function checkLogin(username, password) {
  var userData = fbGet("aqualearn/users/" + safeKey(username));
  if (!userData) return { success: false, message: "Username tidak ditemukan." };

  if (String(userData.password).trim() !== String(password).trim()) {
    return { success: false, message: "Password salah." };
  }

  return {
    success: true,
    userId:  username,
    name:    userData.nama_lengkap,
    role:    userData.role
  };
}

function verifikasiDeviceBinding(userId, deviceToken) {
  var key      = safeKey(userId);
  var tokenKey = safeKey(deviceToken);

  // ── CEK BARU: Apakah device ini sudah dipakai akun LAIN? ──
  var reverseBinding = fbGet('aqualearn/device_token_map/' + tokenKey);
  if (reverseBinding && reverseBinding.user_id && reverseBinding.user_id !== userId) {
    return {
      success: false,
      message: '⛔ Akses Ditolak: Perangkat ini sudah terdaftar untuk akun mahasiswa lain.\n\n'
             + 'Satu perangkat hanya boleh digunakan oleh SATU akun.\n'
             + 'Hubungi dosen jika Anda merasa ini kesalahan.'
    };
  }

  var existing = fbGet('aqualearn/device_binding/' + key);

  // ── LOGIN PERTAMA: Ikat perangkat ke akun DAN akun ke perangkat ──
  if (!existing) {
    fbPut('aqualearn/device_binding/' + key, {
      device_token:  deviceToken,
      waktu_tertaut: new Date().toISOString()
    });
    // Tulis reverse mapping
    fbPut('aqualearn/device_token_map/' + tokenKey, {
      user_id:       userId,
      waktu_tertaut: new Date().toISOString()
    });
    return { success: true, isNewBind: true };
  }

  // ── Exact match: lolos ──
  if (existing.device_token === deviceToken) {
    return { success: true, isNewBind: false };
  }

  // ── Partial match OS+Browser (Safari ITP workaround) ──
  var savedParts = String(existing.device_token).split('_');
  var newParts   = String(deviceToken).split('_');
  var savedOs      = savedParts[0] || '';
  var savedBrowser = savedParts[1] || '';
  var newOs        = newParts[0]   || '';
  var newBrowser   = newParts[1]   || '';

  if (savedOs === newOs && savedBrowser === newBrowser && savedOs !== 'unknown') {
    // Hapus reverse mapping lama, tulis yang baru
    var oldTokenKey = safeKey(existing.device_token);
    fbDelete('aqualearn/device_token_map/' + oldTokenKey);
    
    fbPut('aqualearn/device_binding/' + key, {
      device_token:     deviceToken,
      waktu_tertaut:    existing.waktu_tertaut,
      waktu_diperbarui: new Date().toISOString()
    });
    fbPut('aqualearn/device_token_map/' + tokenKey, {
      user_id:          userId,
      waktu_tertaut:    existing.waktu_tertaut,
      waktu_diperbarui: new Date().toISOString()
    });
    return { success: true, isNewBind: false, wasRebound: true };
  }

  // ── Benar-benar device berbeda: tolak ──
  function cap(t) {
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Tidak Dikenali';
  }
  return {
    success: false,
    message: '⛔ Akses Ditolak: Akun ini sudah tertaut dengan perangkat lain.\n\n'
           + '📱 Perangkat Terdaftar:\n'
           + 'OS: '      + cap(savedOs)      + '\n'
           + 'Browser: ' + cap(savedBrowser) + '\n\n'
           + 'Hubungi dosen jika Anda berganti perangkat.'
  };
}

function resetDeviceBindingBatch(nimArray) {
  var count = 0;
  nimArray.forEach(function(nim) {
    var key      = safeKey(nim);
    var existing = fbGet('aqualearn/device_binding/' + key);
    
    // Hapus reverse mapping dulu jika ada
    if (existing && existing.device_token) {
      fbDelete('aqualearn/device_token_map/' + safeKey(existing.device_token));
    }
    
    // Hapus forward binding
    fbDelete('aqualearn/device_binding/' + key);
    count++;
  });
  return { success: true, message: '✅ Berhasil mereset ' + count + ' perangkat.' };
}

// ══════════════════════════════════════════════
// RESET SEMESTER BARU — Wipe seluruh RTDB
// Hanya menyisakan akun dengan role "Dosen"
// ══════════════════════════════════════════════
function resetSemesterBaru() {
  try {
    // 1. Ambil semua user, saring hanya yang role-nya "Dosen"
    var users     = fbGet("aqualearn/users") || {};
    var dosenOnly = {};
    var jumlahDosen = 0;

    Object.keys(users).forEach(function(uKey) {
      if (users[uKey] && users[uKey].role === 'Dosen') {
        dosenOnly[uKey] = users[uKey];
        jumlahDosen++;
      }
    });

    // 2. Hapus SELURUH node aqualearn (courses, enrollments, materials,
    //    quiz, lesson_assign/submit, nilai, grade_config, jadwal,
    //    device_binding, device_token_map, cbt_*, users — semuanya)
    fbDelete("aqualearn");

    // 3. Tulis ulang HANYA akun dosen yang tadi disaring
    if (jumlahDosen > 0) {
      fbPut("aqualearn/users", dosenOnly);
    }

    return {
      success: true,
      message: "Reset semester berhasil! Seluruh data mahasiswa, kelas, nilai, "
              + "materi, kuis, dan presensi telah dihapus. "
              + jumlahDosen + " akun dosen tetap dipertahankan."
    };
  } catch (e) {
    return { success: false, message: "Gagal mereset database: " + e.toString() };
  }
}

// ══════════════════════════════════════════════
// DASHBOARD MAHASISWA — [FIX] Query per-kelas + Cache
// Mencegah Exception: Kuota bandwidth Firebase terlampaui
// ══════════════════════════════════════════════
function getStudentCourses(userId) {
  var uKey     = safeKey(userId);
  var cacheKey = 'student_courses_' + uKey;

  // Cek cache dulu — hindari fetch berulang dalam 5 menit
  var cached = cacheGet(cacheKey);
  if (cached) return cached;

  var coursesData = fbGet("aqualearn/courses") || {};
  var result      = [];

  Object.keys(coursesData).forEach(function(courseKey) {
    // Cek enrollment per-kelas (1 node kecil, bukan seluruh /enrollments)
    var isMember = fbGet("aqualearn/enrollments/" + courseKey + "/" + uKey);
    if (!isMember) return;

    var course = coursesData[courseKey];
    if (!course) return;

    result.push({
      course_id:   courseKey,
      course_name: course.course_name,
      progress:    calculateCourseProgress(userId, courseKey)
    });
  });

  // Simpan ke cache 5 menit
  cachePut(cacheKey, result);
  return result;
}

function getLecturerCourses(dosenId) {
  var courses = fbGet("aqualearn/courses") || {};
  var result  = [];

  Object.keys(courses).forEach(function(cKey) {
    if (courses[cKey].dosen_id === dosenId) {
      result.push({ course_id: cKey, course_name: courses[cKey].course_name });
    }
  });

  return result;
}

function tambahMataKuliah(courseId, courseName, dosenId) {
  var key      = safeKey(courseId);
  var existing = fbGet("aqualearn/courses/" + key);
  if (existing) return { success: false, message: "Kode Kelas sudah digunakan!" };

  fbPut("aqualearn/courses/" + key, {
    course_name: courseName,
    dosen_id:    dosenId
  });
  return { success: true };
}

function hapusMataKuliah(courseId, dosenId) {
  var key    = safeKey(courseId);
  var course = fbGet("aqualearn/courses/" + key);

  if (!course || course.dosen_id !== dosenId) {
    return { success: false, message: "Tidak punya akses." };
  }

  // ── 1. Hapus node yang sudah terstruktur per courseId (aman) ──
  fbDelete("aqualearn/courses/"      + key);
  fbDelete("aqualearn/enrollments/"  + key);
  fbDelete("aqualearn/nilai/"        + key);
  fbDelete("aqualearn/grade_config/" + key);
  fbDelete("aqualearn/jadwal/"       + key);
  fbDelete("aqualearn/lesson_submit/" + key);
  fbDelete("aqualearn/manual_score/"     + key);
  fbDelete("aqualearn/manual_score_log/" + key);

  // ── 2. Hapus materials HANYA milik kelas ini ──
  var allMaterials = fbGet("aqualearn/materials") || {};
  Object.keys(allMaterials).forEach(function(mKey) {
    if (allMaterials[mKey].course_id === courseId) {
      fbDelete("aqualearn/materials/" + mKey);
      // Hapus juga material_track milik materi ini (semua user)
      fbDelete("aqualearn/material_track/" + key + "/" + mKey); // opsional, bersihkan tracker
    }
  });

  // ── 3. Hapus quiz HANYA milik kelas ini ──
  var allQuiz = fbGet("aqualearn/quiz") || {};
  Object.keys(allQuiz).forEach(function(qKey) {
    if (allQuiz[qKey].course_id === courseId) {
      fbDelete("aqualearn/quiz/" + qKey);
      // Hapus quiz_track kelas ini
      fbDelete("aqualearn/quiz_track/" + key);
      // Jika kuis CBT, hapus juga data CBT-nya
      var urlForm = allQuiz[qKey].url_form || "";
      var match   = urlForm.match(/quizId=([^&\s]+)/);
      if (match && match[1]) {
        var cbtQuizId = match[1].trim();
        fbDelete("aqualearn/cbt_questions/"   + cbtQuizId);
        fbDelete("aqualearn/cbt_sessions/"    + cbtQuizId);
        fbDelete("aqualearn/cbt_submissions/" + cbtQuizId);
        fbDelete("aqualearn/cbt_settings/"    + cbtQuizId);
        fbDelete("aqualearn/cbt_violations/"  + cbtQuizId);
        fbDelete("aqualearn/cbt_reset_log/"   + cbtQuizId);
      }
    }
  });

  // ── 4. Hapus lesson_assign HANYA milik kelas ini ──
  var allLesson = fbGet("aqualearn/lesson_assign") || {};
  Object.keys(allLesson).forEach(function(lKey) {
    if (allLesson[lKey].course_id === courseId) {
      fbDelete("aqualearn/lesson_assign/" + lKey);
    }
  });

  // ── 5. Hapus material_track seluruh kelas ini ──
  fbDelete("aqualearn/material_track/" + key);

  // ── 6. Invalidate cache kelas yang dihapus ──
  invalidateCourseCache(courseId);

  return { success: true, message: "Kelas berhasil dihapus beserta seluruh kontennya." };
}

// ══════════════════════════════════════════════
// ENROLLMENTS
// ══════════════════════════════════════════════

function enrollStudentsBatch(courseId, userIds) {
  var cKey    = safeKey(courseId);
  var users   = fbGet("aqualearn/users") || {};
  var members = fbGet("aqualearn/enrollments/" + cKey) || {};

  var berhasil    = 0;
  var tidakAda    = [];
  var sudahMasuk  = [];

  userIds.forEach(function(nim) {
    var uKey = safeKey(nim);
    if (!users[uKey]) { tidakAda.push(nim); return; }
    if (members[uKey]) { sudahMasuk.push(nim); return; }

    members[uKey] = true;
    berhasil++;
  });

  if (berhasil > 0) fbPut("aqualearn/enrollments/" + cKey, members);

  return {
    success:       true,
    message:       berhasil + " mahasiswa didaftarkan.",
    countBerhasil: berhasil,
    nimTidakAda:   tidakAda,
    nimSudahMasuk: sudahMasuk
  };
}

function generatePasswordAcak() {
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // tanpa 0/O/1/I biar tidak rancu
  var pass = '';
  for (var i = 0; i < 6; i++) pass += chars.charAt(Math.floor(Math.random() * chars.length));
  return pass;
}

function importMahasiswaExcelBatch(courseId, mhsArray) {
  var cKey    = safeKey(courseId);
  var users   = fbGet("aqualearn/users") || {};
  var members = fbGet("aqualearn/enrollments/" + cKey) || {};

  var userUpdates   = {};  // akun baru -> ditulis via 1x PATCH
  var akunBaru       = []; // { nim, nama, password } -- tetap dihitung untuk laporan hasil impor
  var mahasiswaLama  = [];
  var sudahMasuk     = [];
  var dilewati       = [];

  mhsArray.forEach(function(row) {
    var nim  = String(row.nim || "").trim();
    var nama = String(row.nama || "").trim();
    if (!nim) { dilewati.push(row); return; }

    var uKey = safeKey(nim);
    if (members[uKey]) { sudahMasuk.push(nim); return; }

    if (!users[uKey]) {
      var passBaru = generatePasswordAcak();
      userUpdates[uKey] = { password: passBaru, nama_lengkap: nama || nim, role: "Mahasiswa" };
      akunBaru.push({ nim: nim, nama: nama || nim, password: passBaru });
    } else {
      mahasiswaLama.push(nim);
    }
    members[uKey] = true;
  });

  if (Object.keys(userUpdates).length > 0) fbPatch("aqualearn/users", userUpdates);
  if (mahasiswaLama.length + akunBaru.length > 0) fbPut("aqualearn/enrollments/" + cKey, members);

  return {
    success:       true,
    message:       (mahasiswaLama.length + akunBaru.length) + " mahasiswa berhasil diproses.",
    akunBaru:      akunBaru,
    mahasiswaLama: mahasiswaLama,
    nimSudahMasuk: sudahMasuk,
    dilewati:      dilewati
  };
}

// ══════════════════════════════════════════════
// KREDENSIAL MAHASISWA — Kompilasi seluruh kelas dosen
// Menggantikan unduhan otomatis per-batch import; dosen
// menarik kredensial (NIM, Nama, Password) kapan saja dari
// seluruh kelas yang ia ampu, langsung dari sumber data (users).
// ══════════════════════════════════════════════
function getKredensialSemuaMahasiswaDosen(dosenId) {
  var courses = fbGet("aqualearn/courses") || {};
  var users   = fbGet("aqualearn/users")   || {};

  var courseIdsDosen = [];
  Object.keys(courses).forEach(function(cKey) {
    if (courses[cKey].dosen_id === dosenId) courseIdsDosen.push(cKey);
  });

  var mapMhs = {}; // uKey -> { nim, nama, password, kelas: [...] }

  courseIdsDosen.forEach(function(cKey) {
    var members   = fbGet("aqualearn/enrollments/" + cKey) || {};
    var namaKelas = courses[cKey].course_name || cKey;

    Object.keys(members).forEach(function(uKey) {
      var u = users[uKey];
      if (!u || u.role !== 'Mahasiswa') return;

      if (!mapMhs[uKey]) {
        mapMhs[uKey] = {
          nim:      uKey,
          nama:     u.nama_lengkap || uKey,
          password: u.password || '',
          kelas:    []
        };
      }
      mapMhs[uKey].kelas.push(namaKelas);
    });
  });

  var result = [];
  Object.keys(mapMhs).forEach(function(uKey) {
    var m = mapMhs[uKey];
    result.push({
      nim:      m.nim,
      nama:     m.nama,
      password: m.password,
      kelas:    m.kelas.join(', ')
    });
  });

  result.sort(function(a, b) { return String(a.nim).localeCompare(String(b.nim)); });

  return result;
}

function unenrollStudent(courseId, userId) {
  fbDelete("aqualearn/enrollments/" + safeKey(courseId) + "/" + safeKey(userId));
  return { success: true };
}

function getStudentManagementData(courseId) {
  var cKey    = safeKey(courseId);
  var members = fbGet("aqualearn/enrollments/" + cKey) || {};
  var users   = fbGet("aqualearn/users") || {};

  var enrolled = [];
  Object.keys(members).forEach(function(uKey) {
    if (!users[uKey]) return;
    enrolled.push({ user_id: uKey, nama: users[uKey].nama_lengkap });
  });

  // Semua mahasiswa (role = Mahasiswa)
  var all = [];
  Object.keys(users).forEach(function(uKey) {
    if (users[uKey].role === "Mahasiswa") {
      all.push({ user_id: uKey, nama_lengkap: users[uKey].nama_lengkap });
    }
  });

  return { enrolled: enrolled, all: all };
}


// ══════════════════════════════════════════════
// MATERIALS
// ══════════════════════════════════════════════

function getCourseMaterials(courseId) {
  var all    = fbGet("aqualearn/materials") || {};
  var result = [];

  Object.keys(all).forEach(function(mKey) {
    var m = all[mKey];
    if (m.course_id === courseId) {
      result.push({ material_id: mKey, course_id: m.course_id,
                    title: m.title, url_drive: m.url_drive });
    }
  });
  return result;
}

function tambahMateri(courseId, title, urlDrive) {
  var mId = "M-" + new Date().getTime();
  fbPut("aqualearn/materials/" + safeKey(mId), {
    course_id: courseId, title: title, url_drive: urlDrive
  });
  invalidateCourseCache(courseId);
  return { success: true };
}

function hapusMateri(materialId) {
  var mat = fbGet("aqualearn/materials/" + safeKey(materialId));
  if (!mat) return { success: false, message: "Materi tidak ditemukan." };
  
  fbDelete("aqualearn/materials/" + safeKey(materialId));
  
  // ── TAMBAHKAN: Hapus material_track untuk materi ini di semua user ──
  var cKey     = safeKey(mat.course_id);
  var matTrack = fbGet("aqualearn/material_track/" + cKey) || {};
  
  Object.keys(matTrack).forEach(function(uKey) {
    if (matTrack[uKey] && matTrack[uKey][safeKey(materialId)]) {
      fbDelete("aqualearn/material_track/" + cKey + "/" + uKey + "/" + safeKey(materialId));
    }
  });

  invalidateCourseCache(mat.course_id);
  return { success: true };
}

function logMaterialAccess(userId, materialId) {
  var mat = fbGet("aqualearn/materials/" + safeKey(materialId));
  if (!mat) return false;

  var path = "aqualearn/material_track/"
           + safeKey(mat.course_id) + "/"
           + safeKey(userId) + "/"
           + safeKey(materialId);

  fbPut(path, new Date().toISOString());
  invalidateCourseCache(mat.course_id);
  // [FIX] Invalidate cache dashboard mahasiswa agar progress terupdate
  cacheRemove('student_courses_' + safeKey(userId));
  return true;
}


// ══════════════════════════════════════════════
// QUIZ
// ══════════════════════════════════════════════

function getCourseQuizzes(courseId, userId) {
  var all    = fbGet("aqualearn/quiz") || {};
  var result = [];

  var doneIds = {};
  if (userId) {
    var tracks = fbGet("aqualearn/quiz_track/" + safeKey(courseId)
                     + "/" + safeKey(userId)) || {};
    Object.keys(tracks).forEach(function(qKey) { doneIds[qKey] = true; });
  }

  Object.keys(all).forEach(function(qKey) {
    var q = all[qKey];
    if (q.course_id !== courseId) return;
    result.push({
      quiz_id:    qKey,
      course_id:  q.course_id,
      title:      q.title,
      url_form:   q.url_form,
      tipe_kuis:  q.tipe_kuis || 'kuis',   // ← tambahkan ini
      dikerjakan: !!doneIds[qKey]
    });
  });

  return result;
}

function tambahKuis(courseId, title, urlForm, tipeKuis) {
  var qId = "Q-" + new Date().getTime();
  fbPut("aqualearn/quiz/" + safeKey(qId), {
    course_id:  courseId,
    title:      title,
    url_form:   urlForm,
    tipe_kuis:  tipeKuis || "kuis"   // default: kuis biasa
  });
  invalidateCourseCache(courseId);
  return { success: true };
}

function hapusKuis(quizId) {
  var q = fbGet("aqualearn/quiz/" + safeKey(quizId));
  if (!q) return { success: false, message: "Kuis tidak ditemukan." };

  fbDelete("aqualearn/quiz/" + safeKey(quizId));

  // ── TAMBAHKAN: Hapus quiz_track untuk kuis ini di semua user ──
  var cKey      = safeKey(q.course_id);
  var qTrackC   = fbGet("aqualearn/quiz_track/" + cKey) || {};

  Object.keys(qTrackC).forEach(function(uKey) {
    if (qTrackC[uKey] && qTrackC[uKey][safeKey(quizId)]) {
      fbDelete("aqualearn/quiz_track/" + cKey + "/" + uKey + "/" + safeKey(quizId));
    }
  });

  invalidateCourseCache(q.course_id);
  return { success: true };
}

function logQuizAccess(userId, quizId) {
  var q = fbGet("aqualearn/quiz/" + safeKey(quizId));
  if (!q) return false;

  var path = "aqualearn/quiz_track/"
           + safeKey(q.course_id) + "/"
           + safeKey(userId) + "/"
           + safeKey(quizId);

  fbPut(path, new Date().toISOString());
  invalidateCourseCache(q.course_id);
  // [FIX] Invalidate cache dashboard mahasiswa agar progress terupdate
  cacheRemove('student_courses_' + safeKey(userId));
  return true;
}

// Fungsi baru: Dosen menandai seluruh anggota kelompok sekaligus
function tandaiAnggotaKelompok(courseId, quizId, anggotaIds) {
  var count = 0;
  anggotaIds.forEach(function(uid) {
    var path = "aqualearn/quiz_track/"
             + safeKey(courseId) + "/"
             + safeKey(uid) + "/"
             + safeKey(quizId);
    fbPut(path, new Date().toISOString());
    cacheRemove('paket_personal_' + courseId + '_' + uid);
    count++;
  });
  invalidateCourseCache(courseId);
  return { success: true, message: count + " anggota kelompok berhasil ditandai." };
}

// ══════════════════════════════════════════════
// LESSON LEARN
// ══════════════════════════════════════════════

function getCourseLessons(courseId) {
  var all    = fbGet("aqualearn/lesson_assign") || {};
  var result = [];

  Object.keys(all).forEach(function(aKey) {
    var l = all[aKey];
    if (l.course_id !== courseId) return;

    var deadlineMs = 0;
    var parts      = String(l.deadline).split("-");
    if (parts.length === 3) {
      var d = new Date(parseInt(parts[2]), parseInt(parts[1]) - 1,
                       parseInt(parts[0]), 23, 59, 59);
      deadlineMs = d.getTime();
    }

    result.push({
      assign_id:   aKey,
      course_id:   l.course_id,
      topic:       l.topic,
      deadline:    l.deadline,
      deadline_ms: deadlineMs
    });
  });

  return result;
}

function tambahLesson(courseId, topic, deadline) {
  var aId = "L-" + new Date().getTime();
  fbPut("aqualearn/lesson_assign/" + safeKey(aId), {
    course_id: courseId, topic: topic, deadline: deadline
  });
  invalidateCourseCache(courseId);
  return { success: true };
}

function hapusLesson(assignId) {
  var l = fbGet("aqualearn/lesson_assign/" + safeKey(assignId));
  if (!l) return { success: false, message: "Lesson tidak ditemukan." };

  // Hapus lesson_assign dulu
  fbDelete("aqualearn/lesson_assign/" + safeKey(assignId));
  
  // Hapus lesson_submit hanya untuk assign ini (bukan seluruh kelas)
  fbDelete("aqualearn/lesson_submit/" + safeKey(l.course_id) + "/" + safeKey(assignId));
  
  invalidateCourseCache(l.course_id);
  return { success: true };
}

function submitLesson(assignId, userId, insight) {
  var l = fbGet("aqualearn/lesson_assign/" + safeKey(assignId));
  if (!l) return false;

  var path = "aqualearn/lesson_submit/"
           + safeKey(l.course_id) + "/"
           + safeKey(assignId) + "/"
           + safeKey(userId);

  fbPut(path, {
    insight:   insight,
    status:    "Hadir",
    timestamp: new Date().toISOString()
  });

  invalidateCourseCache(l.course_id);
  // [FIX] Invalidate cache dashboard mahasiswa agar progress terupdate
  cacheRemove('student_courses_' + safeKey(userId));
  return true;
}

function getSubmittedLessonIds(userId) {
  // Perlu scan semua course — cukup efisien karena data per user kecil
  var allSubmit = fbGet("aqualearn/lesson_submit") || {};
  var ids       = [];

  Object.keys(allSubmit).forEach(function(cKey) {
    Object.keys(allSubmit[cKey]).forEach(function(aKey) {
      if (allSubmit[cKey][aKey][safeKey(userId)]) {
        ids.push(aKey);
      }
    });
  });

  return ids;
}


// ══════════════════════════════════════════════
// JADWAL
// ══════════════════════════════════════════════

function getJadwalKelas(courseId) {
  var jadwal = fbGet("aqualearn/jadwal/" + safeKey(courseId)) || {};
  var result = [];

  Object.keys(jadwal).forEach(function(jKey) {
    var j = jadwal[jKey];
    if (!j || !j.pertemuan) return; // skip baris kosong/corrupt

    result.push({
      jadwal_id:   jKey,
      pertemuan:   j.pertemuan   || "",
      tanggal:     j.tanggal     || "",
      waktu:       j.waktu       || "",
      mode:        j.mode        || "Luring",
      lokasi_link: j.lokasi_link || ""
    });
  });

  // Urutkan berdasarkan tanggal ascending (format DD-MM-YYYY)
  result.sort(function(a, b) {
    function toMs(tgl) {
      var p = String(tgl).split("-");
      if (p.length !== 3) return 0;
      // DD-MM-YYYY → new Date(YYYY, MM-1, DD)
      return new Date(parseInt(p[2]), parseInt(p[1]) - 1, parseInt(p[0])).getTime();
    }
    return toMs(a.tanggal) - toMs(b.tanggal);
  });

  return result;
}

function tambahJadwal(courseId, pertemuan, tanggal, waktu, mode, lokasiLink) {
  var jId = "J-" + new Date().getTime();
  fbPut("aqualearn/jadwal/" + safeKey(courseId) + "/" + jId, {
    pertemuan: pertemuan, tanggal: tanggal, waktu: waktu,
    mode: mode, lokasi_link: lokasiLink
  });
  invalidateCourseCache(courseId);
  return { success: true };
}

function hapusJadwal(courseId, jadwalId) {
  fbDelete("aqualearn/jadwal/" + safeKey(courseId) + "/" + jadwalId);
  invalidateCourseCache(courseId);
  return { success: true };
}


// ══════════════════════════════════════════════
// NILAI
// ══════════════════════════════════════════════

function getRekapNilaiMahasiswa(courseId, userId) {
  var data   = fbGet("aqualearn/nilai/" + safeKey(courseId) + "/" + safeKey(userId)) || {};
  var result = [];

  Object.keys(data).forEach(function(jKey) {
    var entry = data[jKey];
    result.push({ jenis_nilai: entry.jenis, nilai: entry.nilai });
  });

  return result;
}

function getSemuaNilaiKelas(courseId) {
  var nilaiKelas = fbGet("aqualearn/nilai/" + safeKey(courseId)) || {};
  var users      = fbGet("aqualearn/users") || {};
  var result     = [];

  Object.keys(nilaiKelas).forEach(function(uKey) {
    var userNilai = nilaiKelas[uKey];
    var nama      = users[uKey] ? users[uKey].nama_lengkap : "Tidak Ditemukan";

    Object.keys(userNilai).forEach(function(jKey) {
      var entry = userNilai[jKey];
      result.push({
        jenis_nilai_key: jKey,
        user_id:         uKey,
        nama:            nama,
        jenis_nilai:     entry.jenis,
        nilai:           entry.nilai
      });
    });
  });

  return result;
}

function tambahNilaiMahasiswa(courseId, userId, jenisNilai, nilai) {
  var jKey = safeJenisNilai(jenisNilai);
  var path = "aqualearn/nilai/" + safeKey(courseId) + "/" + safeKey(userId) + "/" + jKey;

  fbPut(path, { jenis: jenisNilai, nilai: parseFloat(nilai) });
  invalidateCourseCache(courseId);
  return { success: true };
}

function hapusNilaiMahasiswa(courseId, userId, jenisNilaiKey) {
  var path = "aqualearn/nilai/" + safeKey(courseId) + "/" + safeKey(userId) + "/" + jenisNilaiKey;
  fbDelete(path);
  invalidateCourseCache(courseId);
  return { success: true };
}

function importNilaiBatch(courseId, jenisNilai, dataNilaiArray) {
  var cKey    = safeKey(courseId);
  var jKey    = safeJenisNilai(jenisNilai);
  var members = fbGet("aqualearn/enrollments/" + cKey) || {};
  var count   = 0;

  dataNilaiArray.forEach(function(item) {
    var nim  = String(item.nim).trim();
    var uKey = safeKey(nim);
    if (!members[uKey]) return;

    var path = "aqualearn/nilai/" + cKey + "/" + uKey + "/" + jKey;
    fbPut(path, { jenis: jenisNilai, nilai: parseFloat(item.nilai) });
    count++;
  });

  invalidateCourseCache(courseId);
  return { success: true, message: count + " data nilai berhasil diimpor!" };
}


// ══════════════════════════════════════════════
// GRADE CONFIG
// ══════════════════════════════════════════════

function getAdminGradeConfig(courseId) {
  var data = fbGet("aqualearn/grade_config/" + safeKey(courseId));
  if (!data) return { bobot: {}, is_released: false };
  return {
    bobot:       data.bobot || {},
    is_released: data.is_released === true
  };
}

function saveGradeConfig(courseId, bobotJsonStr, isReleased) {
  var bobot = {};
  try { bobot = JSON.parse(bobotJsonStr); } catch(e) {}

  fbPut("aqualearn/grade_config/" + safeKey(courseId), {
    bobot:       bobot,
    is_released: isReleased
  });
  return { success: true, message: "Pengaturan bobot berhasil disimpan!" };
}

// ══════════════════════════════════════════════
// RANKING & PROGRESS (kalkulasi dari Firebase)
// ══════════════════════════════════════════════

function calculateCourseProgress(userId, courseId) {
  var cKey = safeKey(courseId);
  var uKey = safeKey(userId);

  var materials   = fbGet("aqualearn/materials")  || {};
  var matTrack    = fbGet("aqualearn/material_track/" + cKey + "/" + uKey) || {};
  var quizAll     = fbGet("aqualearn/quiz")        || {};
  var quizTrack   = fbGet("aqualearn/quiz_track/"  + cKey + "/" + uKey) || {};
  var lessonAll   = fbGet("aqualearn/lesson_assign") || {};
  var lessonSubmit = fbGet("aqualearn/lesson_submit/" + cKey) || {};

  var matIds     = Object.keys(materials).filter(function(k){ return materials[k].course_id === courseId; });
  var quizIds    = Object.keys(quizAll).filter(function(k){ return quizAll[k].course_id === courseId; });
  var lessonIds  = Object.keys(lessonAll).filter(function(k){ return lessonAll[k].course_id === courseId; });

  var matDone    = matIds.filter(function(k){ return !!matTrack[safeKey(k)]; }).length;
  var quizDone   = quizIds.filter(function(k){ return !!quizTrack[safeKey(k)]; }).length;
  var lessonDone = lessonIds.filter(function(k){
    return lessonSubmit[safeKey(k)] && lessonSubmit[safeKey(k)][uKey];
  }).length;

  var pMat    = matIds.length    > 0 ? (matDone    / matIds.length)    * 40 : 0;
  var pLesson = lessonIds.length > 0 ? (lessonDone / lessonIds.length) * 40 : 0;
  var pQuiz   = quizIds.length   > 0 ? (quizDone   / quizIds.length)   * 20 : 0;

  return Math.round(pMat + pLesson + pQuiz);
}

function getStudentRankings(courseId) {
  var cKey    = safeKey(courseId);
  var members = fbGet("aqualearn/enrollments/" + cKey) || {};
  var users   = fbGet("aqualearn/users") || {};

  var matAll     = fbGet("aqualearn/materials")  || {};
  var quizAll    = fbGet("aqualearn/quiz")        || {};
  var lessonAll  = fbGet("aqualearn/lesson_assign") || {};
  var matTrackC  = fbGet("aqualearn/material_track/"  + cKey) || {};
  var quizTrackC = fbGet("aqualearn/quiz_track/"      + cKey) || {};
  var lSubC      = fbGet("aqualearn/lesson_submit/"   + cKey) || {};
  var manualScoreC  = fbGet("aqualearn/manual_score/"    + cKey) || {};

  var matIds    = Object.keys(matAll).filter(function(k){ return matAll[k].course_id === courseId; });
  var quizIds   = Object.keys(quizAll).filter(function(k){ return quizAll[k].course_id === courseId; });
  var lessonIds = Object.keys(lessonAll).filter(function(k){ return lessonAll[k].course_id === courseId; });

  var rankings = [];

  Object.keys(members).forEach(function(uKey) {
    var nama     = users[uKey] ? users[uKey].nama_lengkap : uKey;
    var matTrack = matTrackC[uKey] || {};
    var qTrack   = quizTrackC[uKey] || {};

    // Poin materi
    var totalMat   = Object.keys(matTrack).length;
    var uniqueMat  = matIds.filter(function(k){ return !!matTrack[safeKey(k)]; }).length;
    var dupMat     = totalMat - uniqueMat;
    var scoreMat   = (uniqueMat * 5) + (dupMat * 3);

    // Poin kuis
    var uniqueQuiz = quizIds.filter(function(k){ return !!qTrack[safeKey(k)]; }).length;
    var scoreQuiz  = uniqueQuiz * 10;

    // Poin lesson
    var doneLessons = lessonIds.filter(function(k){
      return lSubC[safeKey(k)] && lSubC[safeKey(k)][uKey];
    }).length;
    var scoreLesson = doneLessons * 10;

    // Last Active — timestamp terbaru dari materi, kuis, atau lesson
    var lastActive = null;
    Object.keys(matTrack).forEach(function(k){
      var t = matTrack[k];
      if (t && (!lastActive || t > lastActive)) lastActive = t;
    });
    Object.keys(qTrack).forEach(function(k){
      var t = qTrack[k];
      if (t && (!lastActive || t > lastActive)) lastActive = t;
    });
    lessonIds.forEach(function(k){
      var entry = lSubC[safeKey(k)] && lSubC[safeKey(k)][uKey];
      if (entry && entry.timestamp && (!lastActive || entry.timestamp > lastActive)) {
        lastActive = entry.timestamp;
      }
    });

    var scoreManual = parseFloat(manualScoreC[uKey]) || 0;

    rankings.push({ userId: uKey, nama: nama, skor: scoreMat + scoreQuiz + scoreLesson + scoreManual, lastActive: lastActive });
  });

  rankings.sort(function(a, b){ return b.skor - a.skor; });
  return rankings;
}

function getInactiveStudents(courseId) {
  return getStudentRankings(courseId)
    .filter(function(r){ return r.skor === 0; })
    .map(function(r){ return r.nama; });
}


// ══════════════════════════════════════════════
// SKOR MANUAL (Keaktifan Kelas — ditambahkan Dosen)
// ══════════════════════════════════════════════
function tambahSkorManual(courseId, userId, poin, keterangan) {
  var cKey = safeKey(courseId);
  var uKey = safeKey(userId);

  var pathTotal = "aqualearn/manual_score/" + cKey + "/" + uKey;
  var existing  = fbGet(pathTotal) || 0;
  var updated   = parseFloat(existing) + parseFloat(poin);

  fbPut(pathTotal, updated);

  // Log riwayat penambahan (audit trail, tidak wajib ditampilkan di UI)
  var logId = "MS-" + new Date().getTime();
  fbPut("aqualearn/manual_score_log/" + cKey + "/" + uKey + "/" + logId, {
    poin:       parseFloat(poin),
    keterangan: keterangan || "",
    waktu:      new Date().toISOString()
  });

  invalidateCourseCache(courseId);
  cacheRemove('student_courses_' + uKey);

  return {
    success: true,
    message: "✅ Skor berhasil ditambahkan (" + (poin > 0 ? "+" : "") + poin + " poin)."
  };
}

// ══════════════════════════════════════════════
// PAKET DATA RUANG KELAS MAHASISWA — Optimized (v3)
// Hemat Bandwidth & Filter Otomatis
// ══════════════════════════════════════════════
function getPaketDataRuangKelas(courseId, userId) {
  var cKey = safeKey(courseId);
  var uKey = safeKey(userId);

  // ── 1. Fetch data SATU KALI dengan Filter Kelas ──
  // Hanya mengambil data materi, kuis, dan tugas milik kelas ini saja
  var allMat     = fbGetFiltered('aqualearn/materials', 'course_id', courseId) || {};
  var allQuiz    = fbGetFiltered('aqualearn/quiz', 'course_id', courseId) || {};
  var allLesson  = fbGetFiltered('aqualearn/lesson_assign', 'course_id', courseId) || {};
  
  // Ambil data pendukung (spesifik path kelas/user)
  var cbtSet     = fbGet('aqualearn/cbt_settings')   || {};
  var qtData     = fbGet('aqualearn/quiz_track/' + cKey + '/' + uKey) || {};
  var lSubCourse = fbGet('aqualearn/lesson_submit/'  + cKey)          || {};
  var nilaiMhs   = fbGet('aqualearn/nilai/' + cKey + '/' + uKey)     || {};
  var gradeRaw   = fbGet('aqualearn/grade_config/'   + cKey);
  var jadwalRaw  = fbGet('aqualearn/jadwal/'         + cKey)          || {};

  // ── 2. Proses Materi ──
  var materials = [];
  Object.keys(allMat).forEach(function(k) {
    var m = allMat[k];
    materials.push({ 
      material_id: k, 
      course_id: m.course_id,
      title: m.title || '', 
      url_drive: m.url_drive || '' 
    });
  });

  // ── 3. Proses Kuis + Info CBT + Status Dikerjakan ──
  var doneQuizIds = {};
  Object.keys(qtData).forEach(function(k) { doneQuizIds[k] = true; });

  var quizzes = [];
  Object.keys(allQuiz).forEach(function(k) {
    var q = allQuiz[k];
    var urlForm = q.url_form || '';
    
    // Deteksi ID Kuis CBT dari URL Google Form
    var cbtQuizId = '';
    var match = urlForm.match(/quizId=([^&\s]+)/);
    if (match && match[1]) cbtQuizId = match[1].trim();
    
    var deadline = '', duration = 0;
    if (cbtQuizId && cbtSet[cbtQuizId]) {
      deadline = cbtSet[cbtQuizId].deadline           || '';
      duration = parseInt(cbtSet[cbtQuizId].duration_minutes) || 0;
    }
    
    quizzes.push({ 
      quiz_id: k, 
      course_id: courseId, 
      title: q.title || '',
      url_form: urlForm,
      tipe_kuis: q.tipe_kuis || "kuis",   // ← tambahan field
      dikerjakan: !!doneQuizIds[safeKey(k)],
      cbt_deadline: deadline, 
      cbt_duration_menit: duration 
    });
  });

  // ── 4. Proses Lesson (Hanya tampilkan yang belum dikumpulkan) ──
  var lessons = [];
  Object.keys(allLesson).forEach(function(k) {
    var l = allLesson[k];
    
    // Cek apakah mahasiswa ini sudah mengumpulkan tugas ini
    var lessonSub = lSubCourse[safeKey(k)];
    if (lessonSub && lessonSub[uKey]) return; // Jika sudah submit, jangan tampilkan di daftar

    var deadlineMs = 0;
    var parts = String(l.deadline).split('-');
    if (parts.length === 3) {
      deadlineMs = new Date(
        parseInt(parts[2]), parseInt(parts[1]) - 1,
        parseInt(parts[0]), 23, 59, 59
      ).getTime();
    }
    lessons.push({ 
      assign_id: k, 
      course_id: l.course_id, 
      topic: l.topic || '',
      deadline: l.deadline || '', 
      deadline_ms: deadlineMs 
    });
  });

  // ── 5. Format Nilai & Pengaturan Bobot ──
  var nilai = [];
  Object.keys(nilaiMhs).forEach(function(jKey) {
    nilai.push({ 
      jenis_nilai: nilaiMhs[jKey].jenis, 
      nilai: nilaiMhs[jKey].nilai 
    });
  });

  var gradeConfig = { bobot: {}, is_released: false };
  if (gradeRaw) {
    gradeConfig = { 
      bobot: gradeRaw.bobot || {}, 
      is_released: gradeRaw.is_released === true 
    };
  }

  // ── 6. Proses Jadwal (Diurutkan berdasarkan tanggal) ──
  var jadwal = [];
  Object.keys(jadwalRaw).forEach(function(jKey) {
    var j = jadwalRaw[jKey];
    if (!j || !j.pertemuan) return;
    jadwal.push({ 
      jadwal_id: jKey, 
      pertemuan: j.pertemuan || '',
      tanggal: j.tanggal || '', 
      waktu: j.waktu || '',
      mode: j.mode || 'Luring', 
      lokasi_link: j.lokasi_link || '' 
    });
  });
  
  jadwal.sort(function(a, b) {
    function toMs(tgl) {
      var p = String(tgl).split('-');
      if (p.length !== 3) return 0;
      return new Date(parseInt(p[2]), parseInt(p[1]) - 1, parseInt(p[0])).getTime();
    }
    return toMs(a.tanggal) - toMs(b.tanggal);
  });

  // Kembalikan semua data dalam satu paket
  return {
    materials:   materials,
    quizzes:     quizzes,
    lessons:     lessons,
    nilai:       nilai,
    gradeConfig: gradeConfig,
    jadwal:      jadwal
  };
}

// ══════════════════════════════════════════════
// PAKET DATA ANALITIK KELAS — Ultimate Version
// ══════════════════════════════════════════════
function getPaketDataAnalitikKelas(courseId) {
  var cKey = safeKey(courseId);

  // ── 1. Fetch data SATU KALI, TAPI HANYA UNTUK KELAS INI ──
  // Menggunakan fbGetFiltered agar bandwidth sangat super hemat!
  var allMat    = fbGetFiltered('aqualearn/materials', 'course_id', courseId) || {};
  var allQuiz   = fbGetFiltered('aqualearn/quiz', 'course_id', courseId) || {};
  var allLesson = fbGetFiltered('aqualearn/lesson_assign', 'course_id', courseId) || {};
  
  var cbtSet    = fbGet('aqualearn/cbt_settings')   || {};
  var users     = fbGet('aqualearn/users')           || {};
  var members   = fbGet('aqualearn/enrollments/' + cKey)      || {};
  var matTrackC = fbGet('aqualearn/material_track/' + cKey)   || {};
  var qTrackC   = fbGet('aqualearn/quiz_track/'     + cKey)   || {};
  var lSubC     = fbGet('aqualearn/lesson_submit/'  + cKey)   || {};
  var nilaiCKey = fbGet('aqualearn/nilai/'          + cKey)   || {};
  var jadwalRaw = fbGet('aqualearn/jadwal/'         + cKey)   || {};
  var manualScoreC  = fbGet('aqualearn/manual_score/'   + cKey)   || {};

  // ── 2. Format materi ──
  var materials = [];
  Object.keys(allMat).forEach(function(k) {
    var m = allMat[k];
    materials.push({ material_id: k, course_id: m.course_id, title: m.title || '', url_drive: m.url_drive || '' });
  });

  // ── 3. Format kuis ──
  var quizzes = [];
  Object.keys(allQuiz).forEach(function(k) {
    var q = allQuiz[k];
    var urlForm = q.url_form || '';
    var cbtQuizId = '';
    var match = urlForm.match(/quizId=([^&\s]+)/);
    if (match && match[1]) cbtQuizId = match[1].trim();
    var deadline = '', duration = 0;
    if (cbtQuizId && cbtSet[cbtQuizId]) {
      deadline = cbtSet[cbtQuizId].deadline || '';
      duration = parseInt(cbtSet[cbtQuizId].duration_minutes) || 0;
    }
    quizzes.push({ 
      quiz_id: k, 
      course_id: courseId, 
      title: q.title || '', 
      url_form: urlForm,
      tipe_kuis: q.tipe_kuis || "kuis",   // ← tambahan field
      dikerjakan: false, 
      cbt_deadline: deadline, 
      cbt_duration_menit: duration 
    });
  });

  // ── 4. Format lesson ──
  var lessons = [];
  Object.keys(allLesson).forEach(function(k) {
    var l = allLesson[k];
    var deadlineMs = 0;
    var parts = String(l.deadline).split('-');
    if (parts.length === 3) {
      deadlineMs = new Date(parseInt(parts[2]), parseInt(parts[1]) - 1, parseInt(parts[0]), 23, 59, 59).getTime();
    }
    lessons.push({ assign_id: k, course_id: l.course_id, topic: l.topic || '', deadline: l.deadline || '', deadline_ms: deadlineMs });
  });

  // ── 5. Daftar mahasiswa ──
  var enrolled = [];
  Object.keys(members).forEach(function(uKey) {
    if (!users[uKey]) return;
    enrolled.push({ user_id: uKey, nama: users[uKey].nama_lengkap });
  });
  var all = [];
  Object.keys(users).forEach(function(uKey) {
    if (users[uKey].role === 'Mahasiswa') all.push({ user_id: uKey, nama_lengkap: users[uKey].nama_lengkap });
  });

  // ── 6. Ranking (Aman karena data mat/quiz/lesson di atas sudah spesifik 1 kelas) ──
  var matIds    = Object.keys(allMat);
  var quizIds   = Object.keys(allQuiz);
  var lessonIds = Object.keys(allLesson);

  var rankings = [];
  Object.keys(members).forEach(function(uKey) {
    var nama    = users[uKey] ? users[uKey].nama_lengkap : uKey;
    var matTrk  = matTrackC[uKey] || {};
    var qTrk    = qTrackC[uKey]   || {};

    var totalMatClick = Object.keys(matTrk).length;
    var uniqueMat     = matIds.filter(function(k) { return !!matTrk[safeKey(k)]; }).length;
    var scoreMat      = (uniqueMat * 5) + ((totalMatClick - uniqueMat) * 3);
    var scoreQuiz     = quizIds.filter(function(k) { return !!qTrk[safeKey(k)]; }).length * 10;
    var doneLessons   = lessonIds.filter(function(k) { return lSubC[safeKey(k)] && lSubC[safeKey(k)][uKey]; }).length;
    var scoreLesson   = doneLessons * 10;
    var scoreManual   = parseFloat(manualScoreC[uKey]) || 0;

    // Last Active — timestamp terbaru dari materi, kuis, atau lesson
    var lastActive = null;
    Object.keys(matTrk).forEach(function(k){
      var t = matTrk[k];
      if (t && (!lastActive || t > lastActive)) lastActive = t;
    });
    Object.keys(qTrk).forEach(function(k){
      var t = qTrk[k];
      if (t && (!lastActive || t > lastActive)) lastActive = t;
    });
    lessonIds.forEach(function(k){
      var entry = lSubC[safeKey(k)] && lSubC[safeKey(k)][uKey];
      if (entry && entry.timestamp && (!lastActive || entry.timestamp > lastActive)) {
        lastActive = entry.timestamp;
      }
    });

    rankings.push({ userId: uKey, nama: nama, skor: scoreMat + scoreQuiz + scoreLesson + scoreManual, lastActive: lastActive });
  });
  rankings.sort(function(a, b) { return b.skor - a.skor; });

  var inactive = rankings.filter(function(r) { return r.skor === 0; }).map(function(r) { return r.nama; });

  // ── 7 & 8 Nilai dan Jadwal ──
  var nilaiResult = [];
  Object.keys(nilaiCKey).forEach(function(uKey) {
    var userNilai = nilaiCKey[uKey];
    var nama = users[uKey] ? users[uKey].nama_lengkap : 'Tidak Ditemukan';
    Object.keys(userNilai).forEach(function(jKey) {
      nilaiResult.push({ jenis_nilai_key: jKey, user_id: uKey, nama: nama, jenis_nilai: userNilai[jKey].jenis, nilai: userNilai[jKey].nilai });
    });
  });

  var jadwal = [];
  Object.keys(jadwalRaw).forEach(function(jKey) {
    var j = jadwalRaw[jKey];
    if (!j || !j.pertemuan) return;
    jadwal.push({ jadwal_id: jKey, pertemuan: j.pertemuan || '', tanggal: j.tanggal || '', waktu: j.waktu || '', mode: j.mode || 'Luring', lokasi_link: j.lokasi_link || '' });
  });
  jadwal.sort(function(a, b) {
    function toMs(tgl) {
      var p = String(tgl).split('-');
      if (p.length !== 3) return 0;
      return new Date(parseInt(p[2]), parseInt(p[1]) - 1, parseInt(p[0])).getTime();
    }
    return toMs(a.tanggal) - toMs(b.tanggal);
  });

  return { materials: materials, quizzes: quizzes, lessons: lessons, students: { enrolled: enrolled, all: all }, rankings: rankings, inactive: inactive, nilai: nilaiResult, jadwal: jadwal };
}

// ══════════════════════════════════════════════
// IMPORT KONTEN ANTAR KELAS
// ══════════════════════════════════════════════

function importKontenKelas(sourceCourseId, targetCourseId, newDeadline) {
  var srcMat    = getCourseMaterials(sourceCourseId);
  var srcQuiz   = getCourseQuizzes(sourceCourseId);
  var srcLesson = getCourseLessons(sourceCourseId);

  var tgtMat    = getCourseMaterials(targetCourseId).map(function(m){ return m.title.toLowerCase(); });
  var tgtQuiz   = getCourseQuizzes(targetCourseId).map(function(q){ return q.title.toLowerCase(); });
  var tgtLesson = getCourseLessons(targetCourseId).map(function(l){ return l.topic.toLowerCase(); });

  var t        = new Date().getTime();
  var cMat     = 0;
  var cQuiz    = 0;
  var cLesson  = 0;
  var cbtGagal = 0;

  // ── 1. Salin Materi ──
  srcMat.forEach(function(m, i) {
    if (tgtMat.indexOf(m.title.toLowerCase()) !== -1) return;

    fbPut("aqualearn/materials/" + safeKey("M-" + t + "-IMP" + i), {
      course_id: targetCourseId,
      title:     m.title,
      url_drive: m.url_drive
    });
    cMat++;
  });

  // ── 2. Salin Kuis / Tugas ──
  srcQuiz.forEach(function(q, i) {
    if (tgtQuiz.indexOf(q.title.toLowerCase()) !== -1) return;

    var newQuizDocId = "Q-" + t + "-IMP" + i;
    var urlFormBaru  = q.url_form;
    var tipeKuis     = q.tipe_kuis || 'kuis';
    var isCbt        = q.url_form && q.url_form.indexOf('quizId=') > -1;

    if (isCbt) {
      // ── CBT: Kloning soal & settings ke quizId baru ──
      var matchId = q.url_form.match(/quizId=([^&\s]+)/);
      if (matchId && matchId[1]) {
        var srcCbtId = matchId[1].trim();
        var newCbtId = "KUIS-" + t + "-IMP" + i;

        // Kloning soal (termasuk kunci jawaban & gambar)
        var srcQuestions = fbGet("aqualearn/cbt_questions/" + srcCbtId);
        if (srcQuestions) {
          fbPut("aqualearn/cbt_questions/" + newCbtId, srcQuestions);
        } else {
          cbtGagal++;
          Logger.log("[IMPORT] Soal CBT tidak ditemukan untuk: " + srcCbtId);
        }

        // Kloning settings: durasi, tampilan, penilaian, integritas & kisi-kisi dipertahankan.
        // Jadwal (open_at/deadline), status rilis nilai, dan seed acak TIDAK disalin
        // (dosen harus set jadwal sendiri untuk kelas baru; seed baru dibuat saat disimpan).
        var srcSettings = fbGet("aqualearn/cbt_settings/" + srcCbtId) || {};
        var newSettings = { deadline: "", duration_minutes: srcSettings.duration_minutes || 0 };
        ["display_mode", "allow_back", "result_release", "max_violations", "scoring_mode",
         "weight_pg", "weight_essay", "require_integrity", "integrity_text",
         "blueprint_enabled", "blueprint"].forEach(function(k) {
          if (srcSettings[k] !== undefined && srcSettings[k] !== null) newSettings[k] = srcSettings[k];
        });
        fbPut("aqualearn/cbt_settings/" + newCbtId, newSettings);

        // Ganti quizId lama dengan quizId baru di URL
        urlFormBaru = q.url_form.replace(srcCbtId, newCbtId);
        tipeKuis    = 'cbt'; // pastikan tipe tidak berubah
      }
    }

    fbPut("aqualearn/quiz/" + safeKey(newQuizDocId), {
      course_id: targetCourseId,
      title:     q.title,
      url_form:  urlFormBaru,
      tipe_kuis: tipeKuis
    });
    cQuiz++;
  });

  // ── 3. Salin Lesson Learn ──
  srcLesson.forEach(function(l, i) {
    if (tgtLesson.indexOf(l.topic.toLowerCase()) !== -1) return;

    fbPut("aqualearn/lesson_assign/" + safeKey("L-" + t + "-IMP" + i), {
      course_id: targetCourseId,
      topic:     l.topic,
      deadline:  newDeadline
    });
    cLesson++;
  });

  if (cMat + cQuiz + cLesson > 0) invalidateCourseCache(targetCourseId);

  var pesanCbt = '';
  if (cbtGagal > 0) {
    pesanCbt = ' (⚠ ' + cbtGagal + ' soal CBT gagal diklon, cek log)';
  } else if (cQuiz > 0) {
    var adaCbt = srcQuiz.some(function(q) {
      return q.url_form && q.url_form.indexOf('quizId=') > -1;
    });
    if (adaCbt) pesanCbt = ' (soal CBT berhasil dikloning ke ID baru)';
  }

  return {
    success: true,
    message: "Berhasil: " + cMat + " Materi, " + cQuiz + " Kuis/Tugas, "
           + cLesson + " Presensi diimpor." + pesanCbt
  };
}

// ══════════════════════════════════════════════
// CACHE (tetap pakai ScriptCache untuk speed)
// Firebase sebagai source of truth,
// CacheService sebagai lapisan cepat 5 menit
// ══════════════════════════════════════════════

var CACHE_TTL = 300;

function cacheGet(key) {
  try {
    var raw = CacheService.getScriptCache().get(key);
    return raw ? JSON.parse(raw) : null;
  } catch(e) { return null; }
}

function cachePut(key, data) {
  try {
    var str = JSON.stringify(data);
    if (str.length < 95000) CacheService.getScriptCache().put(key, str, CACHE_TTL);
  } catch(e) {}
}

function cacheRemove(key) {
  try { CacheService.getScriptCache().remove(key); } catch(e) {}
}

function invalidateCourseCache(courseId) {
  var keys = [
    'paket_analitik_' + courseId,
    'paket_kelas_'    + courseId,
    'materials_'      + courseId,
    'quizzes_'        + courseId,
    'lessons_'        + courseId,
    'nilai_'          + courseId,
    'jadwal_'         + courseId
  ];
  CacheService.getScriptCache().removeAll(keys);
}

function refreshAndGetCourseData(courseId) {
  invalidateCourseCache(courseId);
  return {
    success:   true,
    materials: getCourseMaterials(courseId),
    quizzes:   getCourseQuizzes(courseId),
    lessons:   getCourseLessons(courseId)
  };
}

function getScriptUrl() {
  return PropertiesService.getScriptProperties().getProperty('AQUALEARN_PRODUCTION_URL')
         || ScriptApp.getService().getUrl();
}

// logCbtViolations() dipindahkan ke Cbt_backend.gs (mencatat jenis pelanggaran/kejadian
// dan menulis log secara append dengan PATCH). Jangan didefinisikan ulang di sini:
// fungsi global bernama sama di file lain akan saling menimpa.

function backupFirebaseKeGoogleDrive() {
  try {
    var data    = fbGet("aqualearn");
    if (!data) {
      Logger.log("❌ Backup gagal: Firebase mengembalikan data kosong.");
      return;
    }
    var json     = JSON.stringify(data, null, 2);
    var tanggal  = Utilities.formatDate(new Date(), "Asia/Makassar", "yyyy-MM-dd_HH-mm");
    var namaFile = "AquaLearn_Backup_" + tanggal + ".json";
    var folder   = DriveApp.getFolderById("1AaU_i6fn0q6Rw4Muu6ff1KLlcyQjxVVq");
    folder.createFile(namaFile, json, MimeType.PLAIN_TEXT);
    Logger.log("✅ Backup berhasil: " + namaFile);
  } catch(e) {
    Logger.log("❌ Backup gagal: " + e.toString());
  }
}

// Setup trigger — jalankan SATU KALI dari Editor
function setupTriggerBackup() {
  // Hapus trigger lama jika ada
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === "backupFirebaseKeGoogleDrive") {
      ScriptApp.deleteTrigger(t);
    }
  });
  
  // Backup otomatis setiap minggu jam 02.00 WITA
  ScriptApp.newTrigger("backupFirebaseKeGoogleDrive")
  .timeBased()
  .everyWeeks(1)
  .onWeekDay(ScriptApp.WeekDay.SUNDAY)
  .atHour(18) // 02.00 WITA
  .create();
  
  Logger.log("✅ Trigger backup mingguan aktif.");
}

function perbaikiUrlKuisLama() {
  var URL_BENAR = PropertiesService.getScriptProperties().getProperty('AQUALEARN_PRODUCTION_URL');
  if (!URL_BENAR) {
    Logger.log("❌ AQUALEARN_PRODUCTION_URL belum diset atau kosong.");
    return;
  }
  URL_BENAR = URL_BENAR.replace(/\/$/, ''); // buang trailing slash kalau ada

  var allQuiz = fbGet("aqualearn/quiz") || {};
  var updates = {};
  var count   = 0;
  var log     = [];

  for (var docKey in allQuiz) {
    var q = allQuiz[docKey];
    if (!q.url_form) continue;

    var idx = q.url_form.indexOf('?page=');
    if (idx === -1) continue; // format tak dikenali, skip biar aman

    var queryPart = q.url_form.substring(idx);
    var urlBaru   = URL_BENAR + queryPart;

    if (urlBaru !== q.url_form) {
      updates[docKey + "/url_form"] = urlBaru;
      count++;
      log.push(docKey + ": " + q.url_form + " → " + urlBaru);
    }
  }

  if (count === 0) {
    Logger.log("Tidak ada url_form yang perlu diperbaiki.");
    return;
  }

  fbPatch("aqualearn/quiz", updates);
  Logger.log("✅ " + count + " link diperbaiki:\n" + log.join("\n"));
}
