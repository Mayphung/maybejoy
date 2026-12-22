// Cổng chặn trước khi web lên mạng.
// Chạy tự động mỗi lần dựng web (eleventy.config.js gọi). Thấy lỗi là dừng, web cũ vẫn chạy.
// Chạy tay: npm run kiem-tra
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import yaml from "js-yaml";

const GOC = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const doc = (p) => fs.readFileSync(path.join(GOC, p), "utf8");
const json = (p) => JSON.parse(doc(p));
const KHOA_PHAP_LY = "scripts/phap-ly.khoa.json";
const TRANG_PHAP_LY = ["src/chinh-sach-bao-mat.md", "src/dieu-khoan.md"];

export const maPhapLy = () => crypto.createHash("sha256").update(TRANG_PHAP_LY.map(doc).join("\n---\n")).digest("hex").slice(0, 16);

// Chấm điểm giống hệt hàm cham() trong src/assets/js/kiemtra.js (bài kiểu "chon")
function cham(B, tl) {
  const d = {};
  B.ketQua.forEach((r) => (d[r.ma] = 0));
  tl.forEach((k) => { if (k in d) d[k]++; });
  const xep = B.ketQua.map((r) => r.ma).sort((a, b) => d[b] - d[a]);
  const dau = xep.filter((k) => d[k] === d[xep[0]]);
  return { kq: xep[0], ngang: dau.length > 1 ? dau : null };
}

export function kiemTraNguon() {
  const loi = [];
  const site = json("src/_data/site.json");
  const banHang = json("src/_data/banHang.json");
  const xuong = json("src/_data/xuong.json");
  const kiemTra = json("src/_data/kiemTra.json");
  const phapLy = json("src/_data/phapLy.json");

  // Trình soạn thảo Pages CMS: .pages.yml phải đọc được, mỗi ô trong các file chữ phải có chỗ trong trình soạn thảo
  let cfg = null;
  try { cfg = yaml.load(doc(".pages.yml")); } catch (e) { loi.push(`Pages CMS: file .pages.yml bị lỗi cú pháp, trình soạn thảo sẽ không mở được (${String(e.message).split("\n")[0]}).`); }
  if (cfg) {
    const soSanh = (fields, data, duong) => {
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      const ten = new Map((fields || []).map((f) => [f.name, f]));
      for (const [k, v] of Object.entries(data)) {
        const f = ten.get(k);
        if (!f) { loi.push(`Pages CMS: ô "${duong}.${k}" có trong file chữ nhưng không có trong .pages.yml, May sửa trang đó là ô này có thể mất.`); continue; }
        if (f.type === "object" && f.fields) (Array.isArray(v) ? v : [v]).forEach((it, i) => soSanh(f.fields, it, `${duong}.${k}${Array.isArray(v) ? "[" + i + "]" : ""}`));
      }
    };
    for (const e of cfg.content || []) {
      if (e.type === "file" && e.format === "json" && fs.existsSync(path.join(GOC, e.path))) soSanh(e.fields, json(e.path), e.path);
      if (e.type === "file" && e.path && !fs.existsSync(path.join(GOC, e.path))) loi.push(`Pages CMS: mục "${e.label}" trỏ tới file ${e.path} không còn tồn tại.`);
    }
  }

  // Giá: chỉ một chỗ, phải là số
  for (const sp of banHang.sanPham || []) {
    if (!Number.isInteger(sp.gia) || sp.gia <= 0) loi.push(`Bán hàng: món "${sp.ten}" có giá không phải số dương (${sp.gia}).`);
    if (sp.giaSau != null && sp.giaSau !== "" && !(sp.giaSau > sp.gia)) loi.push(`Bán hàng: món "${sp.ten}" có giá sau (${sp.giaSau}) không lớn hơn giá đang bán (${sp.gia}).`);
    if (sp.phong && !(banHang.phong || {})[sp.phong]) loi.push(`Bán hàng: món "${sp.ten}" trỏ tới phòng học "${sp.phong}" không tồn tại.`);
  }
  const maSp = new Set((banHang.sanPham || []).map((s) => s.ma));
  for (const nhom of ["daXong", "dangMay"]) for (const m of xuong[nhom] || []) {
    if (m.sanPham && !maSp.has(m.sanPham)) loi.push(`Ở xưởng May: thẻ "${m.ten}" lấy giá từ mã "${m.sanPham}" nhưng 💳 Bán hàng không có mã này.`);
  }

  // Đặt trước: phải có đủ số người tối thiểu, ngày chốt, ngày giao (trang bán, thư xác nhận và điều khoản dựa vào đây)
  const ngay = (t) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(t || "")); return m ? new Date(`${m[3]}-${m[2]}-${m[1]}T00:00:00Z`) : null; };
  for (const sp of banHang.sanPham || []) {
    if (!sp.datTruoc) continue;
    const d = sp.datTruoc, chot = ngay(d.ngayChot), giao = ngay(d.ngayGiao);
    if (!Number.isInteger(d.canDu) || d.canDu <= 0) loi.push(`Bán hàng: món đặt trước "${sp.ten}" thiếu số người đặt tối thiểu.`);
    if (!chot || isNaN(chot)) loi.push(`Bán hàng: món đặt trước "${sp.ten}" có ngày chốt "${d.ngayChot}" chưa đúng dạng ngày/tháng/năm (08/12/2026).`);
    if (!giao || isNaN(giao)) loi.push(`Bán hàng: món đặt trước "${sp.ten}" có ngày giao "${d.ngayGiao}" chưa đúng dạng ngày/tháng/năm (05/01/2027).`);
    if (chot && giao && !(giao > chot)) loi.push(`Bán hàng: món đặt trước "${sp.ten}" có ngày giao không sau ngày chốt.`);
  }

  // yeswithmay.com: món đang bán phải có trong 💳 Bán hàng và thuộc thương hiệu yes
  const ywm = json("src/_data/ywm.json");
  const spYes = (banHang.sanPham || []).find((s) => s.ma === ywm.sanPham);
  if (!spYes) loi.push(`yeswithmay: món "${ywm.sanPham}" không có trong 💳 Bán hàng.`);
  else if (spYes.thuongHieu !== "yes") loi.push(`yeswithmay: món "${spYes.ten}" chưa ghi thương hiệu yes trong 💳 Bán hàng.`);
  if (!ywm.kyTen) loi.push("yeswithmay: ô Lời ký đang trống.");

  // Bài test: dữ liệu đủ và chấm ra đúng kết quả
  for (const B of kiemTra.bai || []) {
    const ma = B.ketQua.map((r) => r.ma);
    if (new Set(ma).size !== ma.length) loi.push(`Bài test ${B.ma}: có mã kết quả bị trùng.`);
    for (const r of B.ketQua) if (!r.ten || !r.moTa) loi.push(`Bài test ${B.ma}: kết quả "${r.ma}" thiếu tên hoặc mô tả.`);
    if (B.kieu !== "chon") continue;
    const coMat = new Set();
    B.cau.forEach((c, i) => {
      if (!c.chon || c.chon.length < 2) loi.push(`Bài test ${B.ma}: câu ${i + 1} có ít hơn 2 lựa chọn.`);
      for (const o of c.chon || []) {
        if (!ma.includes(o.kq)) loi.push(`Bài test ${B.ma}: câu ${i + 1} có lựa chọn trỏ tới kết quả lạ "${o.kq}".`);
        coMat.add(o.kq);
      }
    });
    for (const m of ma) if (!coMat.has(m)) loi.push(`Bài test ${B.ma}: không câu nào dẫn tới kết quả "${m}".`);
    // Người luôn chọn kiểu X (khi có thể) phải ra đúng X
    for (const X of ma) {
      const dem = Object.fromEntries(ma.map((m) => [m, 0]));
      const tl = B.cau.map((c) => {
        const o = c.chon.find((o) => o.kq === X) || [...c.chon].sort((a, b) => dem[a.kq] - dem[b.kq])[0];
        dem[o.kq]++;
        return o.kq;
      });
      const r = cham(B, tl);
      if (r.kq !== X || r.ngang) loi.push(`Bài test ${B.ma}: người chọn toàn kiểu "${X}" lại ra "${r.kq}"${r.ngang ? " (ngang điểm)" : ""}.`);
    }
  }

  // Chính sách: sửa nội dung thì phải nâng phiên bản
  const khoa = fs.existsSync(path.join(GOC, KHOA_PHAP_LY)) ? json(KHOA_PHAP_LY) : {};
  const hienTai = maPhapLy();
  if (khoa[phapLy.phienBan] !== hienTai) {
    loi.push(khoa[phapLy.phienBan]
      ? `Nội dung Chính sách bảo mật hoặc Điều khoản đã đổi nhưng phienBan (${phapLy.phienBan}) chưa đổi. Nâng phienBan trong src/_data/phapLy.json, rồi chạy: npm run khoa-phap-ly`
      : `Phiên bản chính sách ${phapLy.phienBan} chưa được khoá. Chạy: npm run khoa-phap-ly`);
  }

  // Lời ký phải có
  if (!site.chu?.kyTen) loi.push("Cài đặt: ô Lời ký đang trống.");

  // Không để lộ khoá bí mật trong repo
  const MAU_KHOA = [/\bre_[A-Za-z0-9_]{20,}/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bghp_[A-Za-z0-9]{30,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
  const quet = (thuMuc) => {
    for (const f of fs.readdirSync(path.join(GOC, thuMuc), { withFileTypes: true })) {
      const p = path.join(thuMuc, f.name);
      if (f.isDirectory()) { if (!["node_modules", ".git", "_site", ".wrangler", "images", "qua"].includes(f.name)) quet(p); continue; }
      if (!/\.(js|mjs|json|jsonc|md|njk|yml|yaml|html|css|txt|toml)$/.test(f.name)) continue;
      const t = doc(p);
      if (MAU_KHOA.some((m) => m.test(t))) loi.push(`Có thứ trông giống khoá bí mật trong file ${p}. Xoá khỏi file, khoá chỉ đặt trên Cloudflare.`);
    }
  };
  quet("src"); quet("worker"); quet("scripts");
  for (const f of ["wrangler.jsonc", ".pages.yml", "package.json", "README.md"]) if (fs.existsSync(path.join(GOC, f)) && MAU_KHOA.some((m) => m.test(doc(f)))) loi.push(`Có thứ trông giống khoá bí mật trong file ${f}.`);

  return loi;
}

// Chữ không được lọt lên web
const CAM = [
  [/\bmay\.lat\b/i, "tên miền cũ may.lat"],
  [/workers\.dev/i, "địa chỉ tạm workers.dev"],
  [/\[(điền|thêm|chèn|link|todo|sửa|placeholder)[^\]]*\]/i, "chữ tạm trong ngoặc vuông"],
  [/\bTODO\b|lorem ipsum/i, "chữ nháp"],
  [/\bundefined\b|\[object Object\]|\bNaN\b/, "lỗi dữ liệu (undefined, NaN…)"],
  [/\{[a-zA-Z]\w*\}/, "chữ chờ điền trong ngoặc nhọn (như {ngayGiao})"],
  [/Ôm ôm,\s*May|— May(?! Phung)\b/, "lời ký cũ"],
];
const ANH_TOI_DA_KB = 500;
const chuThay = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');

export function kiemTraKetQua(thuMuc = path.join(GOC, "_site")) {
  const loi = [];
  const site = json("src/_data/site.json");
  const banHang = json("src/_data/banHang.json");
  const ywm = json("src/_data/ywm.json");
  const tien = (n) => Number(n).toLocaleString("vi-VN") + "đ";
  const trang = [];
  const di = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (f.name !== "assets") di(p); } else if (f.name.endsWith(".html")) trang.push(p); } };
  di(thuMuc);
  for (const p of trang) {
    const html = fs.readFileSync(p, "utf8");
    const ten = "/" + path.relative(thuMuc, p).replace(/index\.html$/, "");
    const chu = chuThay(html) + " " + [...html.matchAll(/(?:content|alt|title|aria-label)="([^"]*)"/g)].map((k) => k[1]).join(" ");
    for (const [m, ly] of CAM) { const k = chu.match(m); if (k) loi.push(`${ten}: có ${ly} ("${k[0]}").`); }
    if (!/<title>[^<]+<\/title>/.test(html)) loi.push(`${ten}: thiếu tiêu đề trang.`);
    if (!ten.includes("404") && !/<meta name="description" content="[^"]+"/.test(html)) loi.push(`${ten}: thiếu mô tả cho Google.`);
    for (const k of html.matchAll(/class="(?:signoff|signature)">([^<]*)</g)) if (k[1].trim() !== site.chu.kyTen) loi.push(`${ten}: lời ký là "${k[1].trim()}", không khớp lời ký trong Cài đặt.`);
    // Giá hiện trên trang (chỗ nào có data-gia-cua / data-gia-sau-cua) phải khớp 💳 Bán hàng
    for (const k of html.matchAll(/data-gia(-sau)?-cua="([^"]+)"[^>]*>([^<]*)</g)) {
      const sp = (banHang.sanPham || []).find((s) => s.ma === k[2]);
      const dung = sp && (k[1] ? sp.giaSau : sp.gia);
      if (!dung || k[3].trim() !== tien(dung)) loi.push(`${ten}: giá "${k[3].trim()}" của "${k[2]}" không khớp 💳 Bán hàng (${dung ? tien(dung) : "không có món này"}).`);
    }
    // Ảnh trong web: file phải có thật, không quá nặng (ảnh điện thoại thường 3–5 MB, trang sẽ chậm), và có câu tả ảnh
    for (const k of html.matchAll(/<img\b[^>]*>/g)) {
      const src = (k[0].match(/\ssrc="([^"]+)"/) || [])[1];
      if (!src || !src.startsWith("/assets/images/")) continue;
      const tep = path.join(thuMuc, decodeURI(src.split(/[?#]/)[0]));
      if (!fs.existsSync(tep)) { loi.push(`${ten}: không tìm thấy ảnh ${src}. Tải ảnh lên lại hoặc chọn ảnh khác.`); continue; }
      const kb = Math.round(fs.statSync(tep).size / 1024);
      if (kb > ANH_TOI_DA_KB) loi.push(`${ten}: ảnh ${src} nặng ${kb} KB (tối đa ${ANH_TOI_DA_KB} KB). Thu nhỏ ảnh (vd. tinypng.com, hoặc chụp màn hình ảnh rồi dùng ảnh đó) rồi tải lên lại.`);
      const alt = (k[0].match(/\salt="([^"]*)"/) || [])[1];
      if (!alt || !alt.trim()) loi.push(`${ten}: ảnh ${src} chưa có câu tả ảnh. Điền ô "Tả ảnh trong một câu" (hoặc viết vào trong ![...] nếu ảnh nằm giữa bài).`);
    }
    // yeswithmay: lời ký riêng, không lẫn lời ký của mayphung.com
    if (ten.startsWith("/yes/")) {
      for (const k of html.matchAll(/class="y-ky">([^<]*)</g)) if (k[1].trim() !== ywm.kyTen) loi.push(`${ten}: lời ký là "${k[1].trim()}", không khớp lời ký trong ywm.json.`);
      if (/bit by bit/i.test(chu)) loi.push(`${ten}: trang yeswithmay lẫn chữ "bit by bit" của mayphung.com.`);
    }
  }
  // Thư 3 tuần một lần: đủ tiêu đề, đúng mã bài test, và link tới mayphung.com phải mở được (bài đổi tiêu đề là link đổi theo)
  const thuBT = json("src/_data/thuBaTuan.json");
  const maTest = new Set((json("src/_data/kiemTra.json").bai || []).map((b) => b.ma));
  for (const [ten, ds] of [["người đã mua", thuBT.mua], ["người làm test", thuBT.test]]) for (const t of ds || []) {
    const goi = `✉️ Thư 3 tuần một lần (${ten}), thư "${t.tieuDe || "chưa có tiêu đề"}"`;
    if (!t.tieuDe || !t.noiDung || !/^https:\/\/\S+$/.test(t.link || "")) loi.push(`${goi}: thiếu tiêu đề, nội dung hoặc link https://.`);
    for (const m of String(t.bai || "").split(",").map((x) => x.trim()).filter(Boolean)) if (!maTest.has(m)) loi.push(`${goi}: không có bài test "${m}".`);
    for (const k of `${t.link} ${t.noiDung}`.matchAll(/https:\/\/mayphung\.com(\/[^\s)?#]*)/g)) if (!fs.existsSync(path.join(thuMuc, k[1], k[1].endsWith("/") ? "index.html" : ""))) loi.push(`${goi}: link ${k[0]} không mở được. Mở bài trên web rồi chép lại link.`);
  }
  // Giá khoá học trên trang bán và thẻ Ở xưởng May phải khớp giá thu tiền
  const kd = (banHang.sanPham || []).find((s) => s.ma === "emotion-course");
  if (kd) {
    const giaChu = kd.gia.toLocaleString("vi-VN") + "đ";
    for (const t of ["khoang-dung-cam-xuc", "o-xuong-may"]) {
      const p = path.join(thuMuc, t, "index.html");
      if (fs.existsSync(p) && !fs.readFileSync(p, "utf8").includes(giaChu)) loi.push(`/${t}/: không thấy giá ${giaChu} như trong 💳 Bán hàng.`);
    }
  }
  return loi;
}

export function baoLoi(loi, buoc) {
  if (!loi.length) return;
  const thu = `\n✋ Web chưa được đưa lên vì còn ${loi.length} lỗi (${buoc}):\n` + loi.map((l) => "  • " + l).join("\n") + "\n";
  throw new Error(thu);
}

// Chạy tay: node scripts/kiem-tra.mjs  |  node scripts/kiem-tra.mjs khoa
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  if (process.argv[2] === "khoa") {
    const phapLy = json("src/_data/phapLy.json");
    const khoa = fs.existsSync(path.join(GOC, KHOA_PHAP_LY)) ? json(KHOA_PHAP_LY) : {};
    if (khoa[phapLy.phienBan] && khoa[phapLy.phienBan] !== maPhapLy()) {
      console.error(`Phiên bản ${phapLy.phienBan} đã khoá với nội dung khác. Nâng phienBan trong src/_data/phapLy.json trước.`);
      process.exit(1);
    }
    khoa[phapLy.phienBan] = maPhapLy();
    fs.writeFileSync(path.join(GOC, KHOA_PHAP_LY), JSON.stringify(khoa, null, 2) + "\n");
    console.log(`Đã khoá chính sách phiên bản ${phapLy.phienBan}.`);
  } else {
    const loi = [...kiemTraNguon(), ...(fs.existsSync(path.join(GOC, "_site")) ? kiemTraKetQua() : [])];
    if (loi.length) { console.error(loi.map((l) => "• " + l).join("\n")); process.exit(1); }
    console.log("✅ Không thấy lỗi.");
  }
}
