let cvReady = false;
let streaming = false;
let isFrozen = false;
let streamObj = null;
let hasilAktif = null;
let scanningKeyMode = false;

const OPSI = ["A", "B", "C", "D"];
let kunciArr = JSON.parse(localStorage.getItem("omr_kunci_v2") || "null") || Array(30).fill("A");
let rekapSiswa = JSON.parse(localStorage.getItem("omr_rekap_v2") || "[]");

const video = document.getElementById("videoInput");
const canvas = document.getElementById("mainCanvas");
const ctx = canvas.getContext("2d");
const jumlahSoalEl = document.getElementById("jumlahSoal");
const jumlahKolomEl = document.getElementById("jumlahKolom");

renderKeyEditor();
renderRekapDanAnalisis();

function onOpenCvReady() {
  cvReady = true;
  const sb = document.getElementById("statusBar");
  sb.textContent = "✅ Siap! Pilih 'Kamera Live' atau 'Scan / Foto Siswa'—tidak perlu mengetik jawaban siswa.";
  sb.classList.add("ready");
}

jumlahSoalEl.addEventListener("change", () => {
  let n = parseInt(jumlahSoalEl.value, 10);
  if (isNaN(n) || n < 1) n = 1;
  if (n > 40) n = 40;
  jumlahSoalEl.value = n;
  renderKeyEditor();
});

jumlahKolomEl.addEventListener("change", () => {
  if (!streaming && hasilAktif) {
    reprocessFromTempIfAvailable();
  }
});

function renderKeyEditor() {
  const n = parseInt(jumlahSoalEl.value, 10) || 30;
  while (kunciArr.length < n) kunciArr.push("A");
  if (kunciArr.length > n) kunciArr = kunciArr.slice(0, n);
  localStorage.setItem("omr_kunci_v2", JSON.stringify(kunciArr));

  const container = document.getElementById("keyEditor");
  container.innerHTML = "";
  for (let i = 0; i < n; i++) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "key-chip";
    chip.title = "Klik untuk mengganti kunci A / B / C / D";
    chip.innerHTML = `<span>No. ${i + 1}</span><b>${kunciArr[i]}</b>`;
    chip.addEventListener("click", () => {
      const nextIdx = (OPSI.indexOf(kunciArr[i]) + 1) % 4;
      kunciArr[i] = OPSI[nextIdx];
      localStorage.setItem("omr_kunci_v2", JSON.stringify(kunciArr));
      chip.querySelector("b").textContent = kunciArr[i];
    });
    container.appendChild(chip);
  }
}

// Scan lembar kunci otomatis tanpa mengetik
document.getElementById("keyFileInput").addEventListener("change", (e) => {
  if (!e.target.files.length || !cvReady) return;
  loadImageToCanvas(e.target.files[0], (src) => {
    const detected = extractAnswersFromMat(src);
    if (detected) {
      kunciArr = detected.map((j) => (j === "-" ? "A" : j));
      localStorage.setItem("omr_kunci_v2", JSON.stringify(kunciArr));
      renderKeyEditor();
      alert("✅ Kunci jawaban berhasil dipindai otomatis dari lembar kunci!");
    }
  });
});

// Scan / foto lembar jawaban siswa
document.getElementById("studentFileInput").addEventListener("change", (e) => {
  if (!e.target.files.length) return;
  stopCamera();
  loadImageToCanvas(e.target.files[0], (src) => {
    gradeMat(src, false);
  });
});

function loadImageToCanvas(file, callback) {
  const img = document.getElementById("tempImg");
  img.src = URL.createObjectURL(file);
  img.onload = () => {
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    if (cvReady) {
      let src = cv.imread(canvas);
      callback(src);
      src.delete();
    }
  };
}

function reprocessFromTempIfAvailable() {
  const img = document.getElementById("tempImg");
  if (!img.src || !cvReady) return;
  let src = cv.imread(canvas);
  gradeMat(src, false);
  src.delete();
}

function stopCamera() {
  streaming = false;
  if (streamObj) {
    streamObj.getTracks().forEach((t) => t.stop());
    streamObj = null;
  }
}

async function startCamera() {
  if (!cvReady) {
    alert("Tunggu hingga OpenCV selesai dimuat.");
    return;
  }
  try {
    stopCamera();
    streamObj = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    video.srcObject = streamObj;
    await video.play();
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    streaming = true;
    isFrozen = false;
    document.getElementById("btnFreeze").disabled = false;
    document.getElementById("btnFreeze").textContent = "⏸ Bekukan";
    requestAnimationFrame(loopCamera);
  } catch (err) {
    alert("Kamera tidak dapat diakses: " + err.message + "\nPastikan website dibuka menggunakan HTTPS.");
  }
}

function toggleFreeze() {
  isFrozen = !isFrozen;
  const btn = document.getElementById("btnFreeze");
  if (isFrozen) {
    btn.textContent = "▶ Lanjut";
  } else {
    btn.textContent = "⏸ Bekukan";
    requestAnimationFrame(loopCamera);
  }
}

function loopCamera() {
  if (!streaming || isFrozen) return;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  let src = cv.imread(canvas);
  gradeMat(src, true);
  src.delete();
  requestAnimationFrame(loopCamera);
}

function warpSheet(src, isLive) {
  let procW = 640;
  let scale = procW / src.cols;
  let small = new cv.Mat();
  cv.resize(src, small, new cv.Size(procW, Math.round(src.rows * scale)), 0, 0, cv.INTER_AREA);

  let gray = new cv.Mat();
  let thresh = new cv.Mat();
  cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY, 0);
  cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
  cv.adaptiveThreshold(gray, thresh, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 21, 10);

  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

  let markers = [];
  for (let i = 0; i < contours.size(); ++i) {
    let cnt = contours.get(i);
    let area = cv.contourArea(cnt);
    if (area > 120 && area < 3200) {
      let rect = cv.boundingRect(cnt);
      let ar = rect.width / rect.height;
      let ext = area / (rect.width * rect.height);
      if (ar >= 0.65 && ar <= 1.4 && ext > 0.7) {
        markers.push({ x: (rect.x + rect.width / 2) / scale, y: (rect.y + rect.height / 2) / scale });
      }
    }
  }

  let dstW = 600, dstH = 750;
  let warped = new cv.Mat();
  let M_inv = null;
  let locked = false;

  if (markers.length >= 4) {
    markers.sort((a, b) => a.y - b.y);
    let topM = markers.slice(0, 2).sort((a, b) => a.x - b.x);
    let botM = markers.slice(-2).sort((a, b) => a.x - b.x);
    let tl = topM[0], tr = topM[1], bl = botM[0], br = botM[1];

    if (Math.hypot(tr.x - tl.x, tr.y - tl.y) > 90 && Math.hypot(bl.x - tl.x, bl.y - tl.y) > 110) {
      let srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
      let dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, dstW, 0, dstW, dstH, 0, dstH]);
      let M = cv.getPerspectiveTransform(srcTri, dstTri);
      M_inv = cv.getPerspectiveTransform(dstTri, srcTri);
      cv.warpPerspective(src, warped, M, new cv.Size(dstW, dstH));
      locked = true;

      if (isLive) {
        ctx.strokeStyle = "#00e676";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(tl.x, tl.y); ctx.lineTo(tr.x, tr.y);
        ctx.lineTo(br.x, br.y); ctx.lineTo(bl.x, bl.y);
        ctx.closePath();
        ctx.stroke();
      }
      srcTri.delete(); dstTri.delete(); M.delete();
    }
  }

  if (!locked && !isLive) {
    cv.resize(src, warped, new cv.Size(dstW, dstH), 0, 0, cv.INTER_AREA);
    locked = true;
  }

  small.delete(); gray.delete(); thresh.delete(); contours.delete(); hierarchy.delete();
  return { locked, warped, M_inv, dstW, dstH };
}

function extractAnswersFromMat(src) {
  const res = warpSheet(src, false);
  if (!res.locked) return null;
  const answers = detectMarkings(res.warped, res.dstW, res.dstH).map((d) => d.jawab);
  res.warped.delete();
  if (res.M_inv) res.M_inv.delete();
  return answers;
}

function detectMarkings(warped, dstW, dstH) {
  const totalSoal = parseInt(jumlahSoalEl.value, 10) || 30;
  const cols = parseInt(jumlahKolomEl.value, 10) || 4;
  const rowsPerCol = Math.ceil(totalSoal / cols);

  let wGray = new cv.Mat();
  let wThresh = new cv.Mat();
  cv.cvtColor(warped, wGray, cv.COLOR_RGBA2GRAY, 0);
  cv.threshold(wGray, wThresh, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);

  const colMap = {
    4: [0.072, 0.308, 0.542, 0.778],
    3: [0.095, 0.405, 0.715],
    2: [0.13, 0.56],
    1: [0.24]
  };
  const colStartX = colMap[cols] || colMap[4];
  const optStepX = cols === 4 ? 0.038 : cols === 3 ? 0.042 : 0.046;
  const rowStartY = 0.088;
  const rowStepY = Math.min(0.0268, 0.27 / Math.max(rowsPerCol, 1));
  const boxW = Math.max(8, Math.round(dstW * 0.026));
  const boxH = Math.max(8, Math.round(dstH * 0.018));

  const results = [];

  for (let i = 0; i < totalSoal; i++) {
    const col = Math.floor(i / rowsPerCol);
    const row = i % rowsPerCol;

    let maxGelap = 0, secondGelap = 0, terpilih = -1;
    let pts = [];

    for (let opt = 0; opt < 4; opt++) {
      const cx = Math.round(dstW * ((colStartX[col] || 0.1) + opt * optStepX));
      const cy = Math.round(dstH * (rowStartY + row * rowStepY));
      pts.push({ x: cx, y: cy });

      const sx = Math.max(0, Math.min(dstW - boxW - 1, cx - Math.round(boxW / 2)));
      const sy = Math.max(0, Math.min(dstH - boxH - 1, cy - Math.round(boxH / 2)));

      const roi = wThresh.roi(new cv.Rect(sx, sy, boxW, boxH));
      const nz = cv.countNonZero(roi);
      roi.delete();

      if (nz > maxGelap) {
        secondGelap = maxGelap;
        maxGelap = nz;
        terpilih = opt;
      } else if (nz > secondGelap) {
        secondGelap = nz;
      }
    }

    const totalPx = boxW * boxH;
    let jawab = "-";
    if ((maxGelap / totalPx) > 0.20 && (maxGelap - secondGelap) > totalPx * 0.065) {
      jawab = OPSI[terpilih];
    }

    results.push({ nomor: i + 1, jawab, terpilih, pts, boxW, boxH });
  }

  wGray.delete();
  wThresh.delete();
  return results;
}

function gradeMat(src, isLive) {
  const sb = document.getElementById("statusBar");
  const res = warpSheet(src, isLive);

  if (!res.locked) {
    sb.textContent = "🔍 Arahkan kamera ke 4 kotak hitam sudut lembar jawaban...";
    sb.classList.remove("locked");
    res.warped.delete();
    if (res.M_inv) res.M_inv.delete();
    return;
  }

  const totalSoal = parseInt(jumlahSoalEl.value, 10) || 30;
  const items = detectMarkings(res.warped, res.dstW, res.dstH);

  let benar = 0, salah = 0, kosong = 0;
  let detailHTML = "";
  let jawabanArray = [];

  items.forEach((it, idx) => {
    const kunciHuruf = kunciArr[idx] || "A";
    const kunciIdx = OPSI.indexOf(kunciHuruf);
    jawabanArray.push(it.jawab);

    if (it.jawab === "-") {
      kosong++;
      detailHTML += `<div class="item item-kosong">${it.nomor}. -</div>`;
      if (isLive && res.M_inv) drawLiveDot(res.M_inv, it.pts[kunciIdx].x, it.pts[kunciIdx].y, "#facc15", false);
      else cv.circle(res.warped, new cv.Point(it.pts[kunciIdx].x, it.pts[kunciIdx].y), 7, new cv.Scalar(234, 179, 8, 255), 2);
    } else if (it.jawab === kunciHuruf) {
      benar++;
      detailHTML += `<div class="item item-benar">${it.nomor}. ${it.jawab} ✓</div>`;
      if (isLive && res.M_inv) drawLiveDot(res.M_inv, it.pts[it.terpilih].x, it.pts[it.terpilih].y, "#22c55e", true);
      else cv.rectangle(res.warped, new cv.Point(it.pts[it.terpilih].x - it.boxW / 2, it.pts[it.terpilih].y - it.boxH / 2), new cv.Point(it.pts[it.terpilih].x + it.boxW / 2, it.pts[it.terpilih].y + it.boxH / 2), new cv.Scalar(34, 197, 94, 255), 2);
    } else {
      salah++;
      detailHTML += `<div class="item item-salah">${it.nomor}. ${it.jawab} (${kunciHuruf})</div>`;
      if (isLive && res.M_inv) {
        drawLiveDot(res.M_inv, it.pts[it.terpilih].x, it.pts[it.terpilih].y, "#ef4444", true);
        drawLiveDot(res.M_inv, it.pts[kunciIdx].x, it.pts[kunciIdx].y, "#22c55e", false);
      } else {
        cv.rectangle(res.warped, new cv.Point(it.pts[it.terpilih].x - it.boxW / 2, it.pts[it.terpilih].y - it.boxH / 2), new cv.Point(it.pts[it.terpilih].x + it.boxW / 2, it.pts[it.terpilih].y + it.boxH / 2), new cv.Scalar(239, 68, 68, 255), 2);
        cv.circle(res.warped, new cv.Point(it.pts[kunciIdx].x, it.pts[kunciIdx].y), 8, new cv.Scalar(34, 197, 94, 255), 2);
      }
    }
  });

  if (!isLive) {
    canvas.width = res.warped.cols;
    canvas.height = res.warped.rows;
    cv.imshow("mainCanvas", res.warped);
  }

  const nilai = ((benar / totalSoal) * 100).toFixed(1);
  sb.textContent = `🎯 Terkoreksi otomatis (${totalSoal} soal): Nilai ${nilai}`;
  sb.classList.add("locked");

  document.getElementById("nilaiAkhir").textContent = nilai;
  document.getElementById("ringkasan").textContent = `Benar: ${benar} | Salah: ${salah} | Kosong: ${kosong}`;
  document.getElementById("detailGrid").innerHTML = detailHTML;

  hasilAktif = {
    totalSoal,
    benar,
    salah,
    kosong,
    nilai: parseFloat(nilai),
    jawabanArray,
    statusPerSoal: items.map((it, idx) => it.jawab === (kunciArr[idx] || "A"))
  };
  document.getElementById("btnSimpan").disabled = false;

  res.warped.delete();
  if (res.M_inv) res.M_inv.delete();
}

function drawLiveDot(M_inv, x, y, color, filled) {
  const m = M_inv.data64F;
  const denom = m[6] * x + m[7] * y + m[8];
  const lx = (m[0] * x + m[1] * y + m[2]) / denom;
  const ly = (m[3] * x + m[4] * y + m[5]) / denom;

  ctx.beginPath();
  ctx.arc(lx, ly, filled ? 7 : 5, 0, Math.PI * 2);
  if (filled) {
    ctx.fillStyle = color;
    ctx.fill();
  } else {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

// ==========================================
// REKAPAN SEMUA SISWA & ANALISIS BUTIR SOAL
// ==========================================

function simpanSiswa() {
  if (!hasilAktif) return;
  const namaEl = document.getElementById("namaSiswa");
  const kelasEl = document.getElementById("kelasSiswa");
  const urut = rekapSiswa.length + 1;

  rekapSiswa.push({
    nama: namaEl.value.trim() || `Peserta ${urut}`,
    kelas: kelasEl.value.trim() || "-",
    totalSoal: hasilAktif.totalSoal,
    benar: hasilAktif.benar,
    salah: hasilAktif.salah,
    kosong: hasilAktif.kosong,
    nilai: hasilAktif.nilai,
    jawaban: hasilAktif.jawabanArray.join(" "),
    statusPerSoal: hasilAktif.statusPerSoal
  });

  localStorage.setItem("omr_rekap_v2", JSON.stringify(rekapSiswa));
  namaEl.value = "";
  renderRekapDanAnalisis();

  if (streaming && isFrozen) toggleFreeze();
}

function hapusSiswa(idx) {
  rekapSiswa.splice(idx, 1);
  localStorage.setItem("omr_rekap_v2", JSON.stringify(rekapSiswa));
  renderRekapDanAnalisis();
}

function resetRekap() {
  if (!rekapSiswa.length) return;
  if (confirm("Hapus seluruh data rekapan dan analisis siswa?")) {
    rekapSiswa = [];
    localStorage.removeItem("omr_rekap_v2");
    renderRekapDanAnalisis();
  }
}

function renderRekapDanAnalisis() {
  const nPeserta = rekapSiswa.length;
  document.getElementById("totalRekap").textContent = nPeserta;
  document.getElementById("stPeserta").textContent = nPeserta;

  const tbody = document.getElementById("bodyRekap");
  const analysisGrid = document.getElementById("itemAnalysisGrid");

  if (nPeserta === 0) {
    document.getElementById("stRata").textContent = "-";
    document.getElementById("stMax").textContent = "-";
    document.getElementById("stMin").textContent = "-";
    tbody.innerHTML = `<tr><td colspan="8" class="empty-msg">Belum ada siswa tersimpan.</td></tr>`;
    analysisGrid.innerHTML = `<div class="empty-msg">Belum ada data siswa untuk dianalisis.</div>`;
    return;
  }

  const nilaiArr = rekapSiswa.map((s) => s.nilai);
  const rata = (nilaiArr.reduce((a, b) => a + b, 0) / nPeserta).toFixed(1);
  const maxVal = Math.max(...nilaiArr).toFixed(1);
  const minVal = Math.min(...nilaiArr).toFixed(1);

  document.getElementById("stRata").textContent = rata;
  document.getElementById("stMax").textContent = maxVal;
  document.getElementById("stMin").textContent = minVal;

  tbody.innerHTML = rekapSiswa
    .map(
      (s, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escapeHtml(s.nama)}</td>
        <td>${escapeHtml(s.kelas)}</td>
        <td>${s.benar}</td>
        <td>${s.salah}</td>
        <td>${s.kosong}</td>
        <td><b>${s.nilai.toFixed(1)}</b></td>
        <td><button class="btn-del" onclick="hapusSiswa(${idx})">Hapus</button></td>
      </tr>
    `
    )
    .join("");

  // Analisis tingkat benar per nomor soal
  const maxSoal = Math.max(...rekapSiswa.map((s) => s.totalSoal));
  let anHTML = "";
  for (let q = 0; q < maxSoal; q++) {
    let pesertaSoalIni = 0;
    let benarSoalIni = 0;
    rekapSiswa.forEach((s) => {
      if (q < s.totalSoal && Array.isArray(s.statusPerSoal)) {
        pesertaSoalIni++;
        if (s.statusPerSoal[q]) benarSoalIni++;
      }
    });
    const pct = pesertaSoalIni > 0 ? Math.round((benarSoalIni / pesertaSoalIni) * 100) : 0;
    const cls = pct >= 70 ? "an-high" : pct >= 40 ? "an-mid" : "an-low";
    anHTML += `<div class="an-box ${cls}">No. ${q + 1}<br>${pct}%</div>`;
  }
  analysisGrid.innerHTML = anHTML;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function unduhExcel() {
  if (!rekapSiswa.length) {
    alert("Belum ada data rekapan untuk diunduh.");
    return;
  }

  const nilaiArr = rekapSiswa.map((s) => s.nilai);
  const rata = (nilaiArr.reduce((a, b) => a + b, 0) / rekapSiswa.length).toFixed(1).replace(".", ",");
  const maxVal = Math.max(...nilaiArr).toFixed(1).replace(".", ",");
  const minVal = Math.min(...nilaiArr).toFixed(1).replace(".", ",");

  let rowsHtml = rekapSiswa
    .map(
      (s, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${escapeHtml(s.nama)}</td>
        <td>${escapeHtml(s.kelas)}</td>
        <td>${s.totalSoal}</td>
        <td>${s.benar}</td>
        <td>${s.salah}</td>
        <td>${s.kosong}</td>
        <td>${s.nilai.toFixed(1).replace(".", ",")}</td>
        <td>${escapeHtml(s.jawaban)}</td>
      </tr>
    `
    )
    .join("");

  const xlsHtml = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office"
          xmlns:x="urn:schemas-microsoft-com:office:excel"
          xmlns="http://www.w3.org/TR/REC-html40">
    <head><meta charset="UTF-8"></head>
    <body>
      <table border="1">
        <thead>
          <tr style="background:#1e3a8a;color:#fff;font-weight:bold;">
            <th>No</th>
            <th>Nama / No. Test</th>
            <th>Kelas</th>
            <th>Jumlah Soal</th>
            <th>Benar</th>
            <th>Salah</th>
            <th>Kosong</th>
            <th>Nilai</th>
            <th>Jawaban Siswa</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr style="background:#f1f5f9;font-weight:bold;">
            <td colspan="7">Rata-rata Kelas</td>
            <td>${rata}</td>
            <td>Tertinggi: ${maxVal} | Terendah: ${minVal}</td>
          </tr>
        </tbody>
      </table>
    </body>
    </html>
  `;

  const blob = new Blob(["\ufeff", xlsHtml], { type: "application/vnd.ms-excel;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Rekap_Nilai_Analisis_${new Date().toISOString().slice(0, 10)}.xls`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
