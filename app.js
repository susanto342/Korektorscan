let cvReady = false;
let streaming = false;
let isFrozen = false;
let streamObj = null;
let hasilTerakhir = null;
let daftarRekap = JSON.parse(localStorage.getItem("rekap_nilai_omr") || "[]");

const video = document.getElementById("videoInput");
const canvas = document.getElementById("mainCanvas");
const ctx = canvas.getContext("2d");
const jumlahSoalEl = document.getElementById("jumlahSoal");
const jumlahKolomEl = document.getElementById("jumlahKolom");
const kunciEl = document.getElementById("kunciJawaban");
const targetCountEl = document.getElementById("targetCount");
const kunciInfoEl = document.getElementById("kunciInfo");

const OPSI = ["A", "B", "C", "D"];

renderTabelRekap();

function onOpenCvReady() {
  cvReady = true;
  const sb = document.getElementById("statusBar");
  sb.textContent = "✅ Siap! Atur jumlah soal & kunci, lalu aktifkan Kamera Live atau pilih file Scan.";
  sb.classList.add("ready");
}

function syncKunciConstraint() {
  let n = parseInt(jumlahSoalEl.value, 10);
  if (isNaN(n) || n < 1) n = 1;
  if (n > 40) n = 40;
  jumlahSoalEl.value = n;

  kunciEl.maxLength = n;
  let cleaned = kunciEl.value.replace(/[^a-dA-D]/g, "").toUpperCase().slice(0, n);
  while (cleaned.length < n) {
    cleaned += OPSI[cleaned.length % 4];
  }
  kunciEl.value = cleaned;

  targetCountEl.textContent = n;
  kunciInfoEl.textContent = `Terisi: ${cleaned.length} / ${n} soal`;
}

jumlahSoalEl.addEventListener("change", syncKunciConstraint);
kunciEl.addEventListener("input", () => {
  const n = parseInt(jumlahSoalEl.value, 10) || 40;
  kunciEl.value = kunciEl.value.replace(/[^a-dA-D]/g, "").toUpperCase().slice(0, n);
  kunciInfoEl.textContent = `Terisi: ${kunciEl.value.length} / ${n} soal`;
});

document.getElementById("fileInput").addEventListener("change", (e) => {
  if (!e.target.files.length) return;
  streaming = false;
  stopCameraStream();
  const img = document.getElementById("tempImg");
  img.src = URL.createObjectURL(e.target.files[0]);
  img.onload = () => {
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    if (cvReady) {
      let src = cv.imread(canvas);
      runGradingOnMat(src, false);
      src.delete();
    }
  };
});

function stopCameraStream() {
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
  syncKunciConstraint();
  try {
    stopCameraStream();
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
    document.getElementById("btnFreeze").textContent = "⏸ Bekukan Hasil";
    requestAnimationFrame(loopCamera);
  } catch (err) {
    alert("Kamera tidak dapat diakses: " + err.message + "\nPastikan website dibuka lewat HTTPS.");
  }
}

function toggleFreeze() {
  isFrozen = !isFrozen;
  const btn = document.getElementById("btnFreeze");
  if (isFrozen) {
    btn.textContent = "▶ Lanjut Live";
  } else {
    btn.textContent = "⏸ Bekukan Hasil";
    requestAnimationFrame(loopCamera);
  }
}

function loopCamera() {
  if (!streaming || isFrozen) return;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  let src = cv.imread(canvas);
  runGradingOnMat(src, true);
  src.delete();
  requestAnimationFrame(loopCamera);
}

function runGradingOnMat(src, isLive) {
  const totalSoal = parseInt(jumlahSoalEl.value, 10) || 40;
  const cols = parseInt(jumlahKolomEl.value, 10) || 4;
  const rowsPerCol = Math.ceil(totalSoal / cols);
  const kunci = kunciEl.value.padEnd(totalSoal, "A");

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
    if (area > 120 && area < 3000) {
      let rect = cv.boundingRect(cnt);
      let ar = rect.width / rect.height;
      let ext = area / (rect.width * rect.height);
      if (ar >= 0.65 && ar <= 1.4 && ext > 0.7) {
        markers.push({ x: (rect.x + rect.width / 2) / scale, y: (rect.y + rect.height / 2) / scale });
      }
    }
  }

  const sb = document.getElementById("statusBar");
  let dstW = 600, dstH = 750;
  let warped = new cv.Mat();
  let M_inv = null;
  let hasWarp = false;

  if (markers.length >= 4) {
    markers.sort((a, b) => a.y - b.y);
    let topM = markers.slice(0, 2).sort((a, b) => a.x - b.x);
    let botM = markers.slice(-2).sort((a, b) => a.x - b.x);
    let tl = topM[0], tr = topM[1], bl = botM[0], br = botM[1];

    if (Math.hypot(tr.x - tl.x, tr.y - tl.y) > 100 && Math.hypot(bl.x - tl.x, bl.y - tl.y) > 120) {
      let srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
      let dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, dstW, 0, dstW, dstH, 0, dstH]);
      let M = cv.getPerspectiveTransform(srcTri, dstTri);
      M_inv = cv.getPerspectiveTransform(dstTri, srcTri);
      cv.warpPerspective(src, warped, M, new cv.Size(dstW, dstH));
      hasWarp = true;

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

  if (!hasWarp) {
    if (isLive) {
      sb.textContent = "🔍 Arahkan kamera ke 4 kotak hitam sudut lembar jawaban...";
      sb.classList.remove("locked");
      small.delete(); gray.delete(); thresh.delete(); contours.delete(); hierarchy.delete(); warped.delete();
      return;
    }
    cv.resize(src, warped, new cv.Size(dstW, dstH), 0, 0, cv.INTER_AREA);
  } else {
    sb.textContent = `🎯 Terkunci! Mengoreksi ${totalSoal} soal secara otomatis...`;
    sb.classList.add("locked");
  }

  let wGray = new cv.Mat();
  let wThresh = new cv.Mat();
  cv.cvtColor(warped, wGray, cv.COLOR_RGBA2GRAY, 0);
  cv.threshold(wGray, wThresh, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);

  const colStartX = cols === 4 ? [0.072, 0.308, 0.542, 0.778] : cols === 2 ? [0.12, 0.56] : [0.22];
  const optStepX = cols === 4 ? 0.038 : 0.045;
  const rowStartY = 0.088;
  const rowStepY = Math.min(0.0268, 0.27 / Math.max(rowsPerCol, 1));
  const boxW = Math.max(8, Math.round(dstW * 0.026));
  const boxH = Math.max(8, Math.round(dstH * 0.018));

  let benar = 0, salah = 0, kosong = 0;
  let detailHTML = "";
  let jawabanList = [];

  for (let soalIdx = 0; soalIdx < totalSoal; soalIdx++) {
    let col = Math.floor(soalIdx / rowsPerCol);
    let row = soalIdx % rowsPerCol;

    let maxGelap = 0, secondGelap = 0, terpilih = -1;
    let pts = [];

    for (let opt = 0; opt < 4; opt++) {
      let cx = Math.round(dstW * ((colStartX[col] || 0.1) + opt * optStepX));
      let cy = Math.round(dstH * (rowStartY + row * rowStepY));
      pts.push({ x: cx, y: cy });

      let sx = Math.max(0, Math.min(dstW - boxW - 1, cx - Math.round(boxW / 2)));
      let sy = Math.max(0, Math.min(dstH - boxH - 1, cy - Math.round(boxH / 2)));

      let roi = wThresh.roi(new cv.Rect(sx, sy, boxW, boxH));
      let nz = cv.countNonZero(roi);
      roi.delete();

      if (nz > maxGelap) {
        secondGelap = maxGelap;
        maxGelap = nz;
        terpilih = opt;
      } else if (nz > secondGelap) {
        secondGelap = nz;
      }
    }

    let totalPx = boxW * boxH;
    let jawab = "-";
    if ((maxGelap / totalPx) > 0.21 && (maxGelap - secondGelap) > totalPx * 0.07) {
      jawab = OPSI[terpilih];
    }

    jawabanList.push(jawab);
    let kHuruf = kunci[soalIdx];
    let kIdx = OPSI.indexOf(kHuruf);

    if (jawab === "-") {
      kosong++;
      detailHTML += `<div class="item item-kosong">${soalIdx + 1}. -</div>`;
      if (isLive && M_inv) drawOverlay(M_inv, pts[kIdx].x, pts[kIdx].y, "#facc15", false);
      else cv.circle(warped, new cv.Point(pts[kIdx].x, pts[kIdx].y), 7, new cv.Scalar(234, 179, 8, 255), 2);
    } else if (jawab === kHuruf) {
      benar++;
      detailHTML += `<div class="item item-benar">${soalIdx + 1}. ${jawab} ✓</div>`;
      if (isLive && M_inv) drawOverlay(M_inv, pts[terpilih].x, pts[terpilih].y, "#22c55e", true);
      else cv.rectangle(warped, new cv.Point(pts[terpilih].x - boxW / 2, pts[terpilih].y - boxH / 2), new cv.Point(pts[terpilih].x + boxW / 2, pts[terpilih].y + boxH / 2), new cv.Scalar(34, 197, 94, 255), 2);
    } else {
      salah++;
      detailHTML += `<div class="item item-salah">${soalIdx + 1}. ${jawab} (${kHuruf})</div>`;
      if (isLive && M_inv) {
        drawOverlay(M_inv, pts[terpilih].x, pts[terpilih].y, "#ef4444", true);
        drawOverlay(M_inv, pts[kIdx].x, pts[kIdx].y, "#22c55e", false);
      } else {
        cv.rectangle(warped, new cv.Point(pts[terpilih].x - boxW / 2, pts[terpilih].y - boxH / 2), new cv.Point(pts[terpilih].x + boxW / 2, pts[terpilih].y + boxH / 2), new cv.Scalar(239, 68, 68, 255), 2);
        cv.circle(warped, new cv.Point(pts[kIdx].x, pts[kIdx].y), 8, new cv.Scalar(34, 197, 94, 255), 2);
      }
    }
  }

  if (!isLive) {
    canvas.width = warped.cols;
    canvas.height = warped.rows;
    cv.imshow("mainCanvas", warped);
  }

  const nilai = ((benar / totalSoal) * 100).toFixed(1);
  document.getElementById("nilaiAkhir").textContent = nilai;
  document.getElementById("ringkasan").textContent = `Total ${totalSoal} Soal • ✅ Benar: ${benar} | ❌ Salah: ${salah} | ⚪ Kosong: ${kosong}`;
  document.getElementById("detailGrid").innerHTML = detailHTML;

  // Simpan hasil deteksi aktif untuk tombol "Simpan ke Rekap"
  hasilTerakhir = {
    totalSoal,
    benar,
    salah,
    kosong,
    nilai,
    jawabanList
  };
  document.getElementById("btnSimpanRekap").disabled = false;

  if (M_inv) M_inv.delete();
  small.delete(); gray.delete(); thresh.delete(); contours.delete(); hierarchy.delete();
  warped.delete(); wGray.delete(); wThresh.delete();
}

function drawOverlay(M_inv, x, y, color, filled) {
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
// FITUR SIMPAN REKAP & UNDUH EXCEL (.XLS)
// ==========================================

function simpanKeRekap() {
  if (!hasilTerakhir) {
    alert("Belum ada hasil pindaian yang dapat disimpan.");
    return;
  }

  const namaInput = document.getElementById("namaSiswa");
  const kelasInput = document.getElementById("kelasSiswa");
  const nomorUrut = daftarRekap.length + 1;
  const nama = namaInput.value.trim() || `Siswa #${nomorUrut}`;
  const kelas = kelasInput.value.trim() || "-";

  daftarRekap.push({
    nama,
    kelas,
    totalSoal: hasilTerakhir.totalSoal,
    benar: hasilTerakhir.benar,
    salah: hasilTerakhir.salah,
    kosong: hasilTerakhir.kosong,
    nilai: hasilTerakhir.nilai,
    jawaban: hasilTerakhir.jawabanList.join(" ")
  });

  localStorage.setItem("rekap_nilai_omr", JSON.stringify(daftarRekap));
  renderTabelRekap();

  // Kosongkan nama siswa agar siap untuk kertas berikutnya
  namaInput.value = "";
  namaInput.focus();

  // Jika kamera sedang dibekukan (freeze), otomatis lanjut live scan kertas berikutnya
  if (streaming && isFrozen) {
    toggleFreeze();
  }
}

function renderTabelRekap() {
  const tbody = document.getElementById("bodyRekap");
  document.getElementById("totalSiswa").textContent = daftarRekap.length;

  if (daftarRekap.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row">Belum ada data nilai yang disimpan.</td></tr>`;
    return;
  }

  tbody.innerHTML = daftarRekap
    .map(
      (item, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escapeHtml(item.nama)}</td>
        <td>${escapeHtml(item.kelas)}</td>
        <td>${item.benar}</td>
        <td>${item.salah}</td>
        <td>${item.kosong}</td>
        <td><b>${item.nilai}</b></td>
        <td><button class="btn-del-row" onclick="hapusBaris(${idx})">Hapus</button></td>
      </tr>
    `
    )
    .join("");
}

function hapusBaris(idx) {
  daftarRekap.splice(idx, 1);
  localStorage.setItem("rekap_nilai_omr", JSON.stringify(daftarRekap));
  renderTabelRekap();
}

function hapusSemuaRekap() {
  if (daftarRekap.length === 0) return;
  if (confirm("Hapus seluruh data rekap nilai siswa?")) {
    daftarRekap = [];
    localStorage.removeItem("rekap_nilai_omr");
    renderTabelRekap();
  }
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function unduhExcel() {
  if (daftarRekap.length === 0) {
    alert("Belum ada data rekap nilai untuk diunduh.");
    return;
  }

  // Membuat tabel HTML berstandar Microsoft Excel (.xls) agar kolom rapi tanpa masalah pemisah koma/titik koma
  let tableHTML = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office"
          xmlns:x="urn:schemas-microsoft-com:office:excel"
          xmlns="http://www.w3.org/TR/REC-html40">
    <head><meta charset="UTF-8"></head>
    <body>
      <table border="1">
        <thead>
          <tr style="background-color:#1d4ed8; color:#ffffff; font-weight:bold;">
            <th>No</th>
            <th>Nama / No. Test</th>
            <th>Kelas</th>
            <th>Jumlah Soal</th>
            <th>Benar</th>
            <th>Salah</th>
            <th>Kosong</th>
            <th>Nilai Akhir</th>
            <th>Detail Jawaban Siswa</th>
          </tr>
        </thead>
        <tbody>
  `;

  daftarRekap.forEach((row, i) => {
    tableHTML += `
      <tr>
        <td>${i + 1}</td>
        <td>${escapeHtml(row.nama)}</td>
        <td>${escapeHtml(row.kelas)}</td>
        <td>${row.totalSoal}</td>
        <td>${row.benar}</td>
        <td>${row.salah}</td>
        <td>${row.kosong}</td>
        <td>${row.nilai.replace(".", ",")}</td>
        <td>${escapeHtml(row.jawaban)}</td>
      </tr>
    `;
  });

  tableHTML += `
        </tbody>
      </table>
    </body>
    </html>
  `;

  const blob = new Blob(["\ufeff", tableHTML], {
    type: "application/vnd.ms-excel;charset=utf-8;"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const tgl = new Date().toISOString().slice(0, 10);

  link.href = url;
  link.download = `Rekap_Nilai_Siswa_${tgl}.xls`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
