// mayphung.com — phần chạy trên máy chủ (Cloudflare Worker)
// Trang tĩnh do Eleventy dựng; Worker chỉ lo mấy việc cần máy chủ:
//   POST /api/dang-ky        nhận email từ các ô đăng ký
//   POST /api/don            tạo đơn, trả mã QR chuyển khoản
//   GET  /api/don/:ma        trang thanh toán hỏi xem đơn đã nhận tiền chưa
//   POST /api/sepay          SePay báo có tiền vào
//   GET  /hoc/*              phòng học: chỉ mở khi có chìa khóa hợp lệ
//   POST /api/kiem-tra       bài kiểm tra: đếm người bắt đầu / làm xong, lưu câu trả lời ẩn danh
//   POST /api/kiem-tra/lien-he  người làm để lại email: lưu lại, gửi phần phân tích
//   GET  /quan-ly/           trang quản lý đơn cho May (cần mật khẩu riêng)
//
// Hai tên miền, một Worker: yeswithmay.com (kênh dạy bán hàng) chạy chung máy chủ, KV, SePay, Resend
// và thư báo cáo với mayphung.com. Worker nhìn tên miền (host) của mỗi lượt ghé:
//   yeswithmay.com/<đường dẫn>  → trang trong _site/yes/<đường dẫn> (Eleventy dựng từ src/yes/)
//   www.yeswithmay.com          → chuyển về yeswithmay.com
//   mayphung.com/yes/...        → chuyển sang yeswithmay.com/...
//   /api/*, /hoc/*              → giống nhau trên cả hai tên miền
// Món có "thuongHieu": "yes" trong banHang.json thì thư từ, chân thư, đường dẫn đều theo yeswithmay.com.
import banHang from "../src/_data/banHang.json";
import kiemTra from "../src/_data/kiemTra.json";
import khoaHoc from "../src/_data/khoaHoc.json";
import phapLy from "../src/_data/phapLy.json";
import ywm from "../src/_data/ywm.json";
import site from "../src/_data/site.json";
import thuDH from "../src/_data/thuDongHanh.json";
import thuSo from "../src/_data/thuSo.json";
import thuBT from "../src/_data/thuBaTuan.json";

const SITE = "https://mayphung.com";
const SITE_YES = ywm.url || "https://yeswithmay.com";
// yes.localhost: để chạy thử trên máy (wrangler dev), không ảnh hưởng web thật
const laHostYes = (h) => h === "yeswithmay.com" || h === "yes.localhost";
const FROM = "May Phung <may@mayphung.com>";
const MA_CHU = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const NGAY = 86400;
// Ghi lại người dùng đồng ý với phiên bản chính sách nào, lúc nào (để kiểm chứng được)
const dongY = () => ({ luc: Date.now(), ban: phapLy.phienBan });

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

const emailHopLe = (e) => typeof e === "string" && e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const sanPham = (ma) => banHang.sanPham.find((s) => s.ma === ma);
const tien = (n) => n.toLocaleString("vi-VN") + "đ";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function taoMa() {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return "MJ" + Array.from(b, (x) => MA_CHU[x % MA_CHU.length]).join("");
}

function b64url(bytes) {
  let s = "";
  for (const x of new Uint8Array(bytes)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const b64urlText = (t) => b64url(new TextEncoder().encode(t));
function b64urlDecodeText(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

async function kyTen(env, phong, email) {
  if (!env.TOKEN_SECRET) throw new Error("Chưa đặt TOKEN_SECRET");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TOKEN_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(phong + ":" + email.toLowerCase()));
  return b64url(sig).slice(0, 32);
}

async function linkPhong(env, phong, email) {
  const p = banHang.phong[phong];
  return `${p.thuongHieu === "yes" ? SITE_YES : SITE}${p.duongDan}?e=${b64urlText(email.toLowerCase())}&k=${await kyTen(env, phong, email)}`;
}

function qrUrl(so, ma) {
  const nh = banHang.nganHang;
  if (!nh.soTaiKhoan) return null;
  return `https://img.vietqr.io/image/${nh.maVietQr}-${nh.soTaiKhoan}-compact2.png?amount=${so}&addInfo=${ma}&accountName=${encodeURIComponent(nh.chuTaiKhoan)}`;
}

// ---------- gửi email ----------
async function guiEmail(env, { to, subject, html, replyTo, from, headers }) {
  if (!env.RESEND_API_KEY) {
    console.log("Chưa có RESEND_API_KEY, bỏ qua email tới", to, subject);
    return false;
  }
  let r;
  try {
    r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: from || env.EMAIL_FROM || FROM, to: [to], subject, html, reply_to: replyTo || env.EMAIL_MAY || undefined, headers }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    console.log("Resend không phản hồi", String(e));
    return false;
  }
  if (!r.ok) console.log("Resend lỗi", r.status, await r.text());
  return r.ok;
}

const E = banHang.email || {};
const EY = ywm.email || {};
// Mỗi thương hiệu một kiểu thư: màu, lời ký, dòng chân thư, người gửi
const THU = {
  may: { nen: "#F4EBE0", the: "#FFFDF8", chu: "#362A24", nut: "#6E2A34", nutChu: "#FBF6EE", phu: "#7A6C64", ky: () => E.kyTen || "bit by bit,\nMay", chan: "mayphung.com · Bạn trả lời thẳng email này là May đọc được.", tu: () => undefined },
  yes: { nen: "#FAF6F0", the: "#FFFDFA", chu: "#2B1D17", nut: "#5E1A28", nutChu: "#FAF6F0", phu: "#7D6B60", ky: () => ywm.kyTen || "May", chan: EY.chanThu || "yeswithmay.com", tu: () => ywm.emailGui || undefined },
};
const thuCua = (sp) => (sp && sp.thuongHieu === "yes" ? THU.yes : THU.may);
const dien = (mau, v) => String(mau || "").replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
// Mỗi dòng một đoạn; dòng bắt đầu bằng "- " thành gạch đầu dòng
const lienKet = (x) => x.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2" style="color:#6E2A34">$1</a>');
const doan = (t) => esc(t).split(/\n/).filter((x) => x.trim()).map(lienKet).map((x) => /^## /.test(x)
  ? `<p style="margin:0 0 18px;padding:14px;background:#F4EBE0;border-radius:8px;text-align:center;font-size:22px;letter-spacing:3px;font-weight:bold;font-family:Menlo,Consolas,monospace">${x.slice(3)}</p>`
  : /^- /.test(x)
  ? `<p style="margin:0 0 8px;padding-left:18px;text-indent:-14px">•&nbsp; ${x.slice(2)}</p>`
  : `<p style="margin:0 0 14px">${x}</p>`).join("");
function khungEmail(noiDung, t = THU.may, chanThem = "") {
  return `<!doctype html><html><body style="margin:0;background:${t.nen};padding:28px 12px;font-family:Arial,Helvetica,sans-serif;color:${t.chu}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:${t.the};border-radius:10px;padding:30px 28px">
<tr><td style="font-size:16px;line-height:1.7">${noiDung}
<p style="margin:28px 0 0">${esc(t.ky()).replace(/\n/g, "<br>")}</p>
</td></tr></table>
<p style="font-size:12px;color:${t.phu};margin:16px 0 0">${esc(t.chan)}</p>${chanThem}
</td></tr></table></body></html>`;
}
const nut = (href, chu, t = THU.may) =>
  `<p style="margin:26px 0"><a href="${esc(href)}" style="background:${t.nut};color:${t.nutChu};text-decoration:none;padding:13px 26px;border-radius:999px;font-weight:bold;display:inline-block">${esc(chu)}</a></p>`;

// ---------- Kit (danh sách email) ----------
// ---------- xử lý ----------
async function dangKy(request, env, ctx) {
  const body = await docBody(request);
  const email = String(body.email || body["fields[email]"] || "").trim().toLowerCase();
  const loai = ["chung", "qua", "sales"].includes(body.loai) ? body.loai : "chung";
  if (!emailHopLe(email)) return json({ ok: false, loi: "Email chưa đúng, bạn xem lại giúp May nhé." }, 400);
  const k = `dk:${email}`;
  const cu = (await env.DB.get(k, "json")) || { email, luc: Date.now(), loai: [] };
  if (!cu.loai.includes(loai)) cu.loai.push(loai);
  cu.dongY = dongY();
  const coQua = loai === "qua" && !!banHang.quaTang.link && !!env.RESEND_API_KEY;
  if (coQua) cu.quaGui = Date.now();
  await env.DB.put(k, JSON.stringify(cu));
  if (coQua) ctx.waitUntil(guiQua(env, email).then((ok) => { if (!ok) { delete cu.quaGui; return env.DB.put(k, JSON.stringify(cu)); } }));
  return json({ ok: true, daGuiQua: coQua });
}

function guiQua(env, email) {
  const v = { ten: banHang.quaTang.ten };
  return guiEmail(env, {
    to: email,
    subject: dien(E.quaTieuDe || "May gửi bạn sổ tay {ten}", v),
    html: khungEmail(doan(dien(E.quaMoDau, v)) + nut(banHang.quaTang.link, dien(E.quaNut || "Mở sổ tay", v)) + doan(dien(E.quaKet, v))),
  });
}

// Người đăng ký nhận quà từ trước khi có file: chưa ai gửi cho họ
async function chuaNhanQua(env) {
  const out = [];
  let cursor;
  do {
    const l = await env.DB.list({ prefix: "dk:", cursor });
    for (const x of l.keys) {
      const e = await env.DB.get(x.name, "json");
      if (e && e.loai?.includes("qua") && !e.quaGui) out.push(e);
    }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return out;
}

async function taoDon(request, env) {
  const body = await docBody(request);
  const email = String(body.email || "").trim().toLowerCase();
  const sp = sanPham(String(body.sp || ""));
  if (!sp) return json({ ok: false, loi: "Không tìm thấy món này." }, 400);
  if (!emailHopLe(email)) return json({ ok: false, loi: "Email chưa đúng, bạn xem lại giúp May nhé." }, 400);
  if (!banHang.nganHang.soTaiKhoan || !env.TOKEN_SECRET) return json({ ok: false, loi: "May đang hoàn tất phần chuyển khoản. Bạn quay lại sau ít phút nhé." }, 503);
  let ma = taoMa();
  for (let i = 0; i < 3 && (await env.DB.get(`don:${ma}`)); i++) ma = taoMa();
  const don = { ma, email, sp: sp.ma, ten: sp.ten, gia: sp.gia, phong: sp.phong, trangThai: "cho", luc: Date.now(), dongY: dongY() };
  const hoTen = String(body.hoTen || "").replace(/[<>&"'\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 30);
  if (hoTen) don.hoTen = hoTen;
  if (body.nhanThu === true) don.nhanThu = dongY(); // tự đánh dấu ô "gửi mình bài viết" (không đánh dấu sẵn)
  const ng = nguonGon(body.nguon);
  if (ng) don.utm = ng;
  await env.DB.put(`don:${ma}`, JSON.stringify(don), { expirationTtl: 30 * NGAY });
  return json({ ok: true, ma, gia: sp.gia, giaChu: tien(sp.gia), qr: qrUrl(sp.gia, ma), nganHang: banHang.nganHang });
}

// Mã utm trên link quảng cáo (utm_source, utm_medium, utm_campaign, utm_content): chỉ giữ chữ, số, . _ -
function nguonGon(x) {
  if (!x || typeof x !== "object") return null;
  const out = {};
  for (const k of ["s", "m", "c", "n"]) {
    const v = String(x[k] ?? "").slice(0, 60);
    if (/^[\w.\-]+$/.test(v)) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}
// (don.nguon là ai xác nhận tiền: SePay hay May; don.utm là link quảng cáo người mua bấm vào)
const tenNguon = (d) => d.utm?.n || d.utm?.c || d.utm?.s || "";

async function xemDon(ma, env) {
  const don = await env.DB.get(`don:${ma}`, "json");
  if (!don) return json({ ok: false }, 404);
  const out = { ok: true, trangThai: don.trangThai };
  if (don.trangThai === "da-nhan") {
    if (don.phong) {
      out.link = await linkPhong(env, don.phong, don.email);
      if (phongCoMatKhau(don.phong)) out.matKhau = await matKhauCua(env, don.phong, don.email);
    }
    else if (sanPham(don.sp)?.datTruoc) out.datTruoc = true;
  }
  return json(out);
}

// Mật khẩu vào lớp: tính ra từ TOKEN_SECRET + email, nên không phải lưu ở đâu và gửi lại thư vẫn ra đúng mật khẩu cũ
const MK_CHU = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
async function hmacByte(env, msg) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TOKEN_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
}
async function matKhauCua(env, phong, email) {
  const b = await hmacByte(env, `mat-khau:${phong}:${email.toLowerCase()}`);
  let m = "";
  for (let i = 0; i < 8; i++) m += MK_CHU[b[i] % MK_CHU.length];
  return m.slice(0, 4) + "-" + m.slice(4);
}
const chuanMK = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0").replace(/I/g, "1");
async function dungMatKhau(env, phong, email, nhap) {
  const a = chuanMK(nhap), b = chuanMK(await matKhauCua(env, phong, email));
  if (!a || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
// Mỗi máy đã nhập mật khẩu có một mã riêng (nằm trong cookie, ký bằng TOKEN_SECRET); danh sách mã của từng người mua lưu ở KV để giới hạn số máy
async function kyThietBi(env, phong, email, id) { return b64url(await hmacByte(env, `may:${phong}:${email.toLowerCase()}:${id}`)).slice(0, 32); }
const maMayMoi = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
const phongCoMatKhau = (ten) => !!banHang.phong[ten]?.canMatKhau;
const loaiMon = (phong) => (phong === "soi-chieu" ? "sổ" : "khóa học");

async function guiChiaKhoa(env, don) {
  const link = await linkPhong(env, don.phong, don.email);
  const loai = loaiMon(don.phong);
  const v = { phong: banHang.phong[don.phong].ten, mon: don.ten, gia: tien(don.gia), ma: don.ma, loai, Loai: loai[0].toUpperCase() + loai.slice(1) };
  if (phongCoMatKhau(don.phong)) v.matkhau = await matKhauCua(env, don.phong, don.email);
  const C = E.thuKhoa?.[don.phong] || {};
  const t = thuCua(sanPham(don.sp));
  return guiEmail(env, {
    to: don.email,
    from: t.tu(),
    subject: dien(E.chiaKhoaTieuDe || "Chìa khóa vào {phong} của bạn", v),
    html: khungEmail(doan(dien(C.moDau, v)) + nut(link, dien(E.chiaKhoaNut || "Vào {phong}", v), t) + (v.matkhau ? doan(dien(C.matKhau, v)) : "") + doan(dien(C.buocDau, v)) + doan(dien(C.ket, v)), t),
  });
}

// Người mua cũ (thư chưa có mật khẩu) hoặc quên mật khẩu: tự gửi mật khẩu vào đúng email lúc mua, mỗi 5 phút một lần
async function guiMatKhauRieng(env, phong, email) {
  const kl = `gui-mk:${phong}:${email.toLowerCase()}`;
  if (await env.DB.get(kl)) return "gan-day";
  const C = E.matKhauRieng || {};
  const v = { phong: banHang.phong[phong].ten, matkhau: await matKhauCua(env, phong, email), soMay: banHang.phong[phong].gioiHanMay || 3 };
  const t = THU.may;
  const link = await linkPhong(env, phong, email);
  const ok = await guiEmail(env, {
    to: email,
    subject: dien(C.tieuDe || "Mật khẩu vào {phong} của bạn", v),
    html: khungEmail(doan(dien(C.moDau, v)) + doan("## " + v.matkhau) + nut(link, dien(E.chiaKhoaNut || "Vào {phong}", v), t) + doan(dien(C.ket, v)), t),
  });
  if (ok) await env.DB.put(kl, "1", { expirationTtl: 300 });
  return ok ? "da-gui" : "loi";
}
const gonEmail = (e) => e.replace(/^(.).*(@.*)$/, "$1***$2");

// Chuyển thiếu tiền: báo người mua số còn thiếu, kèm mã QR cho đúng phần đó
function guiThieuTien(env, don) {
  const thieu = don.gia - (don.daNhan || 0);
  const nh = banHang.nganHang;
  const loai = loaiMon(don.phong);
  const v = { mon: don.ten, gia: tien(don.gia), ma: don.ma, daNhan: tien(don.daNhan || 0), thieu: tien(thieu), loai, Loai: loai[0].toUpperCase() + loai.slice(1) };
  const t = thuCua(sanPham(don.sp));
  const qr = qrUrl(thieu, don.ma);
  const tk = (qr ? `<p style="margin:0 0 14px;text-align:center"><img src="${esc(qr)}" width="220" alt="Mã QR chuyển ${esc(v.thieu)}" style="max-width:100%;border-radius:8px"></p>` : "")
    + doan(`${nh.ten}\nSố tài khoản: ${nh.soTaiKhoan}\nChủ tài khoản: ${nh.chuTaiKhoan}\n- Số tiền: ${v.thieu}\n- Nội dung: ${don.ma}`);
  return guiEmail(env, {
    to: don.email,
    from: t.tu(),
    subject: dien(E.thieuTieuDe || "Còn thiếu {thieu} cho {mon}", v),
    html: khungEmail(doan(dien(E.thieuMoDau, v)) + tk + doan(dien(E.thieuKet, v)), t),
  });
}

// Món đặt trước (chưa có phòng): thư xác nhận giữ chỗ, ngày chốt, ngày giao, cam kết hoàn tiền
function guiDatTruoc(env, don, sp) {
  const dt = sp.datTruoc || {};
  const v = { mon: don.ten, gia: tien(don.gia), ma: don.ma, ngayChot: dt.ngayChot || "", ngayGiao: dt.ngayGiao || "", canDu: dt.canDu ?? "" };
  const t = thuCua(sp);
  return guiEmail(env, {
    to: don.email,
    from: t.tu(),
    subject: dien(EY.datTruocTieuDe || "Đã giữ chỗ: {mon}", v),
    html: khungEmail(doan(dien(EY.datTruocMoDau, v)) + doan(dien(EY.datTruocGiua, v)) + doan(dien(EY.datTruocKet, v)), t),
  });
}

async function xacNhanDon(env, don, nguon) {
  if (don.trangThai === "da-nhan") return false;
  don.trangThai = "da-nhan";
  don.nhanLuc = Date.now();
  don.nguon = nguon;
  await env.DB.put(`don:${don.ma}`, JSON.stringify(don), { expirationTtl: 3650 * NGAY });
  const sp = sanPham(don.sp);
  // Gửi thư cho người mua; lỗi gì cũng đi tiếp để May vẫn nhận được thư báo đơn
  let daGui = null;
  try {
    if (don.phong) {
      if (don.hoTen) await env.DB.put(`goi:${don.email.toLowerCase()}`, don.hoTen);
      const ds = (await env.DB.get(`mua:${don.email}`, "json")) || [];
      if (!ds.includes(don.phong)) ds.push(don.phong);
      await env.DB.put(`mua:${don.email}`, JSON.stringify(ds));
      daGui = await guiChiaKhoa(env, don);
    } else if (sp?.datTruoc) {
      daGui = await guiDatTruoc(env, don, sp);
    }
  } catch (e) {
    console.log("Lỗi khi gửi thư cho người mua", don.ma, String(e));
    daGui = false;
  }
  const yes = sp?.thuongHieu === "yes";
  const loai = sp?.datTruoc ? "Đơn đặt trước" : "Đơn mới";
  const thuNguoiMua = don.phong ? "chìa khóa" : "thư xác nhận đặt trước";
  const ketQuaThu = daGui === null ? "" : daGui
    ? `<p>✅ Web đã tự gửi ${thuNguoiMua} cho người mua.</p>`
    : `<p style="color:#A8522B"><strong>⚠️ Chưa gửi được ${thuNguoiMua} cho người mua.</strong> May vào <a href="${SITE}/quan-ly/">trang quản lý</a>, tìm mã ${don.ma}, bấm "Gửi lại chìa khóa". Nếu vẫn không được thì nhắn Claude xem giúp.</p>`;
  await baoMay(env,
    `${daGui === false ? "⚠️ Chưa gửi được thư · " : "🎉 "}${loai}${yes ? " (yeswithmay)" : ""}: ${don.ten} · ${tien(don.gia)}`,
    `<p>Có đơn vừa thanh toán xong.</p><p><strong>${esc(don.ten)}</strong> · ${tien(don.gia)}<br>Người mua: ${esc(don.email)}<br>Lúc: ${gioVN(don.nhanLuc)}<br>Mã đơn: ${don.ma}<br>Xác nhận bởi: ${esc(nguon)}${tenNguon(don) ? `<br>Đến từ: ${esc(tenNguon(don))}` : ""}</p>${ketQuaThu}`);
  return true;
}

const gioVN = (t) => new Date(t).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
// Thư báo riêng cho May (đơn mới, tiền vào mà web chưa khớp được đơn…)
async function baoMay(env, subject, noiDung) {
  if (!env.EMAIL_MAY) return false;
  try {
    return await guiEmail(env, { to: env.EMAIL_MAY, subject, html: khungEmail(noiDung) });
  } catch (e) {
    console.log("Không gửi được thư báo cho May", String(e));
    return false;
  }
}

async function sepay(request, env, ctx) {
  const auth = request.headers.get("authorization") || "";
  if (!env.SEPAY_API_KEY || auth.replace(/^Apikey\s+/i, "").trim() !== env.SEPAY_API_KEY) return json({ success: false }, 401);
  const tx = await request.json().catch(() => null);
  if (!tx) return json({ success: false }, 400);
  if (tx.transferType !== "in") return json({ success: true });
  if (tx.id && (await env.DB.get(`gd:${tx.id}`))) return json({ success: true });
  if (tx.id) await env.DB.put(`gd:${tx.id}`, "1", { expirationTtl: 90 * NGAY });
  const chu = `${tx.code || ""} ${tx.content || ""} ${tx.description || ""}`.toUpperCase().replace(/[^A-Z0-9]/g, " ");
  const gop = chu.replace(/\s+/g, "");
  const cacMa = new Set([...(chu.match(/MJ[A-Z0-9]{6}/g) || []), ...(gop.match(/MJ[A-Z0-9]{6}/g) || [])]);
  const soTien = Number(tx.transferAmount) || 0;
  const noiDungCk = `Số tiền: ${tien(soTien)}<br>Nội dung chuyển khoản: ${esc(String(tx.content || tx.description || "").slice(0, 200))}<br>Lúc: ${esc(tx.transactionDate || gioVN(Date.now()))}`;
  let khop = false;
  for (const ma of cacMa) {
    const don = await env.DB.get(`don:${ma}`, "json");
    if (!don) continue;
    khop = true;
    // Cộng dồn: người mua chuyển thiếu rồi chuyển nốt (cùng mã) thì đủ là mở phòng
    const tong = (don.trangThai === "da-nhan" ? 0 : don.daNhan || 0) + soTien;
    if (tong >= don.gia) {
      ctx.waitUntil(xacNhanDon(env, don, "SePay"));
    } else {
      don.daNhan = tong;
      don.ghiChu = `Đã nhận ${tong}, thiếu so với ${don.gia}`;
      await env.DB.put(`don:${ma}`, JSON.stringify(don), { expirationTtl: 30 * NGAY });
      ctx.waitUntil((async () => {
        let daBao = false;
        try { daBao = await guiThieuTien(env, don); } catch (e) { console.log("Lỗi gửi thư thiếu tiền", ma, String(e)); }
        await baoMay(env, `⚠️ Chuyển thiếu tiền: ${don.ten} · mã ${don.ma}`,
          `<p>Có người chuyển khoản cho đơn <strong>${don.ma}</strong> (${esc(don.ten)}, ${tien(don.gia)}) nhưng chưa đủ tiền, nên web chưa gửi chìa khóa. Tổng đã nhận: ${tien(tong)}, còn thiếu ${tien(don.gia - tong)}.</p><p>Người mua: ${esc(don.email)}<br>${noiDungCk}</p>` +
          (daBao
            ? `<p>✅ Web đã tự gửi thư báo người mua chuyển nốt ${tien(don.gia - tong)}, kèm mã QR. Họ chuyển đủ (cùng mã đơn) là web tự gửi chìa khóa, May không cần làm gì.</p>`
            : `<p style="color:#A8522B"><strong>⚠️ Chưa gửi được thư báo cho người mua.</strong> May nhắn họ chuyển nốt ${tien(don.gia - tong)} với nội dung ${don.ma}.</p>`) +
          `<p>Nếu họ chuyển nốt mà ghi sai mã, vào <a href="${SITE}/quan-ly/">trang quản lý</a> bấm "Đã nhận tiền" ở đơn này.</p>`);
      })());
    }
    break;
  }
  // Tiền vào có mã MJ… mà không thấy đơn, hoặc đúng bằng giá một món mà không có mã: có thể là người mua quên ghi mã
  const dungGia = banHang.sanPham.some((x) => x.gia && x.gia === soTien);
  if (!khop && (cacMa.size || dungGia)) {
    ctx.waitUntil(baoMay(env, `⚠️ Có tiền vào ${tien(soTien)} nhưng web chưa khớp được đơn`,
      `<p>SePay vừa báo một khoản tiền vào mà web không tìm thấy đơn khớp, nên <strong>chưa gửi chìa khóa cho ai</strong>.</p><p>${noiDungCk}</p><p>Nếu đây là tiền mua khóa: May vào <a href="${SITE}/quan-ly/">trang quản lý</a>, tìm đơn "chờ tiền" cùng số tiền và giờ gần đó, bấm "Đã nhận tiền". Không thấy đơn thì nhắn người mua hỏi email của họ.</p>`));
  }
  return json({ success: true });
}


// ---------- bài kiểm tra ----------
const baiKt = (ma) => (kiemTra.bai || []).find((b) => b.ma === ma && b.hien !== false);
const kqKt = (bai, ma) => (bai.ketQua || []).find((r) => r.ma === ma);
const maNgau = () => Date.now().toString(36) + b64url(crypto.getRandomValues(new Uint8Array(4)));

async function tang(env, khoa) {
  const n = Number((await env.DB.get(khoa)) || 0) + 1;
  await env.DB.put(khoa, String(n), { metadata: { n } });
  return n;
}

function diemGon(diem) {
  if (!diem || typeof diem !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(diem).slice(0, 12)) if (typeof v === "number" && isFinite(v)) out[String(k).slice(0, 20)] = Math.round(v * 100) / 100;
  return out;
}

async function kiemTraGhi(request, env) {
  const body = await docBody(request);
  const bai = baiKt(String(body.bai || ""));
  if (!bai) return json({ ok: false }, 400);
  if (body.buoc === "bat-dau") {
    await tang(env, `dem:${bai.ma}:_bat-dau`);
    return json({ ok: true });
  }
  if (body.buoc !== "xong" || !kqKt(bai, String(body.kq || ""))) return json({ ok: false }, 400);
  const kq = String(body.kq);
  const phu = kqKt(bai, String(body.phu || "")) ? String(body.phu) : "";
  let traLoi = body.traLoi;
  try { traLoi = JSON.parse(JSON.stringify(traLoi ?? null)); } catch { traLoi = null; }
  if (JSON.stringify(traLoi || "").length > 2000) traLoi = null;
  await env.DB.put(`kt:${bai.ma}:${maNgau()}`, JSON.stringify({ luc: Date.now(), kq, phu, diem: diemGon(body.diem), doTinCay: String(body.doTinCay || "").slice(0, 8), traLoi }), { expirationTtl: 730 * NGAY });
  await tang(env, `dem:${bai.ma}:_xong`);
  await tang(env, `dem:${bai.ma}:${kq}`);
  return json({ ok: true });
}

// Phần phân tích viết trong kiemTra.json: "## " là tiêu đề nhỏ, "- " là gạch đầu dòng
function phanTichHtml(t) {
  let out = "", ds = false;
  const chu = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\*(.+?)\*/g, "<em>$1</em>");
  for (let d of String(t || "").split(/\n/)) {
    d = d.trim();
    if (!d) continue;
    if (d.startsWith("- ")) { if (!ds) { out += '<ul style="margin:0 0 14px;padding-left:20px">'; ds = true; } out += `<li style="margin:0 0 8px">${chu(d.slice(2))}</li>`; continue; }
    if (ds) { out += "</ul>"; ds = false; }
    out += d.startsWith("## ") ? `<h3 style="font-family:Georgia,serif;color:#6E2A34;font-size:19px;margin:26px 0 8px">${chu(d.slice(3))}</h3>` : `<p style="margin:0 0 14px">${chu(d)}</p>`;
  }
  return out + (ds ? "</ul>" : "");
}

async function guiPhanTich(env, bai, r, email, r2, diem) {
  const v = { ten: r.ten, phu: r.phu || "", loiNhan: r.loiNhan || "" };
  const T = bai.buocTiep || {};
  const C = kiemTra.chu || {};
  const link = (x) => (String(x || "").startsWith("/") ? SITE + x : x);
  const chu = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\*(.+?)\*/g, "<em>$1</em>");
  const mau = { "do-ruou": "#6E2A34", than: "#362A24", "dat-nung": "#A8522B" }[bai.mau] || "#6E2A34";
  // khối kết quả
  let kq = `<div style="background:${mau};color:#FBF6EE;border-radius:10px;padding:22px 24px;margin:6px 0 22px">
<p style="margin:0 0 4px;font-size:12px;letter-spacing:2px;text-transform:uppercase;opacity:.85">${esc(bai.ten)}</p>
<p style="margin:0;font-family:Georgia,serif;font-size:26px;line-height:1.25;font-weight:bold">${esc(r.ten)}</p>
${r.phu ? `<p style="margin:4px 0 0;font-size:13px;opacity:.85">${esc(r.phu)}</p>` : ""}
<p style="margin:14px 0 0">${chu(r.moTa)}</p></div>`;
  if (r.dau?.length) kq += `<p style="margin:0 0 4px">${esc(C.banCoThe || "Bạn có thể:")}</p><ul style="margin:0 0 14px;padding-left:20px">${r.dau.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  if (r.canGi) kq += `<p style="margin:0 0 14px;padding:12px 16px;border:1.5px dashed #A8522B;border-radius:8px">${bai.nhanCanGi ? `<strong>${esc(bai.nhanCanGi)}</strong> ` : ""}${chu(r.canGi)}</p>`;
  if (r.loiNhan) kq += `<p style="margin:0 0 18px;padding-left:14px;border-left:3px solid #C1653A;font-style:italic;color:#A8522B">${esc(r.loiNhan)}</p>`;
  // điểm từng kiểu
  if (diem && bai.kieu !== "thang") {
    const toiDa = {};
    for (const c of bai.cau || []) for (const o of c.chon || []) toiDa[o.kq] = (toiDa[o.kq] || 0) + 1;
    const xep = (bai.ketQua || []).slice().sort((a, b) => (diem[b.ma] || 0) - (diem[a.ma] || 0));
    kq += `<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 18px;font-size:14px">${xep
      .map((x) => {
        const n = diem[x.ma] || 0, w = Math.round((n / (toiDa[x.ma] || 1)) * 100);
        return `<tr><td style="padding:4px 10px 4px 0;white-space:nowrap;${x.ma === r.ma ? "font-weight:bold;color:#6E2A34" : ""}">${esc(x.ten)}</td><td style="width:60%;padding:4px 0"><div style="background:#EADFD3;border-radius:99px;height:10px"><div style="background:${x.ma === r.ma ? "#C1653A" : "#C9B8A8"};width:${w}%;height:10px;border-radius:99px"></div></div></td><td style="padding:4px 0 4px 10px;text-align:right;color:#7A6C64">${n}</td></tr>`;
      })
      .join("")}</table>`;
  }
  if (r2) kq += `<p style="margin:0 0 18px">${esc(String(C.ngangNhau || "").replace("{ds}", `${r.ten} và ${r2.ten}`))}</p>`;
  const html = khungEmail(
    doan(dien(bai.email?.moDau || "Cảm ơn bạn đã làm bài test cùng May.", v).split("\n")[0]) +
      kq +
      `<h2 style="font-family:Georgia,serif;color:#6E2A34;font-size:22px;margin:30px 0 4px;border-top:1px dotted #6E2A34;padding-top:20px">${esc(C.tieuDePhanTich || "Phân tích chi tiết")}</h2>` +
      phanTichHtml(r.phanTich) +
      (r2 ? `<h2 style="font-family:Georgia,serif;color:#6E2A34;font-size:22px;margin:34px 0 4px;border-top:1px dotted #6E2A34;padding-top:20px">${esc(r2.ten)}</h2><p style="margin:0 0 14px">${chu(r2.moTa)}</p>` + phanTichHtml(r2.phanTich) : "") +
      (bai.ket ? `<p style="margin:22px 0 0;font-family:Georgia,serif;font-style:italic;color:#6E2A34">${esc(bai.ket)}</p>` : "") +
      (T.link && T.nut ? `<p style="margin:26px 0 0">${esc(String(T.chu || "").replace(/\*/g, ""))}</p>` + nut(link(T.link), T.nut) : "") +
      `<p style="margin:18px 0 0;font-size:14px"><a href="${SITE}/kiem-tra/" style="color:#A8522B">${esc(C.lamThemEmail || "Làm thêm bài test khác của May")}</a></p>`
  );
  return guiEmail(env, { to: email, subject: dien(bai.email?.tieuDe || "Kết quả bài test của bạn: {ten}", v), html });
}

async function kiemTraLienHe(request, env, ctx) {
  const body = await docBody(request);
  const bai = baiKt(String(body.bai || ""));
  const r = bai && kqKt(bai, String(body.kq || ""));
  if (!r) return json({ ok: false, loi: "Không tìm thấy bài test này." }, 400);
  const email = String(body.email || "").trim().toLowerCase();
  if (!emailHopLe(email)) return json({ ok: false, loi: "Email chưa đúng, bạn xem lại giúp May nhé." }, 400);
  const phu = kqKt(bai, String(body.phu || "")) ? String(body.phu) : "";
  const diem = diemGon(body.diem);
  // cùng một người bấm gửi lại trong 10 phút: chỉ gửi lại thư, không đếm thêm
  const khoaMoi = `lh-moi:${bai.ma}:${email}`;
  if (!(await env.DB.get(khoaMoi))) {
    await env.DB.put(khoaMoi, "1", { expirationTtl: 600 });
    const ban = { luc: Date.now(), bai: bai.ma, kq: r.ma, phu, diem, email, zalo: "", dongY: dongY() };
    await env.DB.put(`lh:${maNgau()}`, JSON.stringify(ban), { metadata: { luc: ban.luc, bai: bai.ma, kq: r.ma, phu, email, zalo: "" } });
    await tang(env, `dem:${bai.ma}:_lien-he`);
    const k = `dk:${email}`;
    const cu = (await env.DB.get(k, "json")) || { email, luc: Date.now(), loai: [] };
    if (!cu.loai.includes("kiem-tra")) cu.loai.push("kiem-tra");
    cu.kiemTra = { ...(cu.kiemTra || {}), [bai.ma]: r.ma };
    cu.dongY = dongY();
    await env.DB.put(k, JSON.stringify(cu));
  }
  const daGui = env.RESEND_API_KEY ? await guiPhanTich(env, bai, r, email, body.ngang === true && phu ? kqKt(bai, phu) : null, diem) : false;
  return json({ ok: true, daGui: !!daGui });
}

async function soLieuKt(env) {
  const dem = {};
  let cursor;
  do {
    const l = await env.DB.list({ prefix: "dem:", cursor });
    for (const x of l.keys) dem[x.name.slice(4)] = x.metadata?.n ?? Number((await env.DB.get(x.name)) || 0);
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return dem;
}
async function dsLienHe(env, gioiHan = 1000) {
  const out = [];
  let cursor;
  do {
    const l = await env.DB.list({ prefix: "lh:", cursor });
    for (const x of l.keys) if (x.metadata) out.push(x.metadata);
    cursor = l.list_complete || out.length >= gioiHan ? null : l.cursor;
  } while (cursor);
  return out.sort((a, b) => b.luc - a.luc);
}
const tenKq = (baiMa, kqMa) => { const b = (kiemTra.bai || []).find((x) => x.ma === baiMa); return (b && kqKt(b, kqMa)?.ten) || kqMa || ""; };
const tenBai = (ma) => (kiemTra.bai || []).find((x) => x.ma === ma)?.ten || ma;
const csvO = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

// ---------- phòng học ----------
// Video trên Cloudflare Stream: video đặt chế độ "cần vé" (requireSignedURLs), máy chủ chỉ cấp vé
// cho người đã qua kiểm tra chìa khóa, mỗi vé sống vài giờ rồi tự hết hạn.
async function veTokenVideo(env, ten, so) {
  const heads = { "content-type": "application/json", "cache-control": "private, no-store" };
  const bai = ten === "emotion-course" ? (khoaHoc.emotionCourse?.bai || []).find((b) => String(b.so) === String(so)) : null;
  if (!bai || !bai.streamId) return new Response(JSON.stringify({ ok: false }), { status: 404, headers: heads });
  if (!env.CF_STREAM_TOKEN || !env.CF_ACCOUNT_ID) {
    console.log("Chưa có CF_STREAM_TOKEN hoặc CF_ACCOUNT_ID");
    return new Response(JSON.stringify({ ok: false }), { status: 503, headers: heads });
  }
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/stream/${bai.streamId}/token`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.CF_STREAM_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 6 * 3600 }),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => ({}));
    const token = j?.result?.token;
    if (!r.ok || !token) {
      console.log("Stream không cấp được vé", r.status, JSON.stringify(j?.errors || []).slice(0, 300));
      return new Response(JSON.stringify({ ok: false }), { status: 502, headers: heads });
    }
    return new Response(JSON.stringify({ ok: true, url: `https://iframe.videodelivery.net/${token}` }), { headers: heads });
  } catch (e) {
    console.log("Lỗi xin vé Stream", String(e));
    return new Response(JSON.stringify({ ok: false }), { status: 502, headers: heads });
  }
}

// Bấm một nút: mọi video EP trên Stream chỉ phát được trên mayphung.com và cần vé xem
async function khoaTatCaVideo(env) {
  if (!env.CF_STREAM_TOKEN || !env.CF_ACCOUNT_ID) return [0, 0];
  const head = { authorization: `Bearer ${env.CF_STREAM_TOKEN}` };
  let ds = [];
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/stream?per_page=200`, { headers: head, signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && Array.isArray(j.result)) ds = j.result.filter((v) => /^EP\d+\b/i.test(String(v.meta?.name || "")));
  } catch (e) { console.log("Lỗi đọc danh sách Stream", String(e)); }
  let ok = 0, loi = 0;
  for (const v of ds) {
    try {
      const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/stream/${v.uid}`, {
        method: "POST",
        headers: { ...head, "content-type": "application/json" },
        body: JSON.stringify({ requireSignedURLs: true, allowedOrigins: ["mayphung.com", "www.mayphung.com"] }),
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) ok++; else { loi++; console.log("Không khóa được video", v.uid, r.status); }
    } catch (e) { loi++; console.log("Lỗi khóa video", v.uid, String(e)); }
  }
  return [ok, loi];
}

// Trang cho May: so tên video trên Stream (EP0-…, EP1-…) với mã đang dùng trong phòng học
async function kiemTraVideo(env, url) {
  if (!env.CF_STREAM_TOKEN || !env.CF_ACCOUNT_ID) return html(khungTrang("Kiểm tra video", "<h1>Kiểm tra video</h1><p>Chưa có khóa CF_STREAM_TOKEN trên Cloudflare.</p>"));
  let ds = [];
  let loi = "";
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/stream?per_page=200`, { headers: { authorization: `Bearer ${env.CF_STREAM_TOKEN}` }, signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !Array.isArray(j.result)) loi = `Stream trả lỗi ${r.status}: ${JSON.stringify(j.errors || []).slice(0, 200)}`;
    else ds = j.result;
  } catch (e) { loi = String(e); }
  if (loi) return html(khungTrang("Kiểm tra video", `<h1>Kiểm tra video</h1><p>${esc(loi)}</p>`));
  const theoSo = {};
  for (const v of ds) {
    const m = /^EP(\d+)\b/i.exec(String(v.meta?.name || ""));
    if (m) (theoSo[Number(m[1])] ||= []).push(v);
  }
  const bai = khoaHoc.emotionCourse?.bai || [];
  const dong = bai.map((b) => {
    const cacVideo = theoSo[b.so] || [];
    const v = cacVideo.length === 1 ? cacVideo[0] : null;
    const khoa = v ? (v.requireSignedURLs ? "✅" : "❌ chưa bật Require Signed URLs") + " · " + ((v.allowedOrigins || []).includes("mayphung.com") ? "✅ mayphung.com" : "❌ Allowed Origins chưa có mayphung.com") : "";
    const phut = v?.duration > 0 ? `${Math.floor(v.duration / 60)}:${String(Math.round(v.duration % 60)).padStart(2, "0")}` : "";
    const ghi = !cacVideo.length ? "❌ không thấy video tên EP" + b.so : cacVideo.length > 1 ? "❌ có " + cacVideo.length + " video cùng số EP" + b.so : (b.streamId === v.uid ? "✅ web đang dùng đúng mã" : "ℹ️ web chưa dùng mã này");
    return `<tr><td>${b.so}</td><td>${esc(b.ten)}</td><td>${esc(v?.meta?.name || "")}</td><td><code>${esc(v?.uid || "")}</code></td><td>${phut}</td><td>${khoa}</td><td>${ghi}</td></tr>`;
  }).join("");
  const muaLa = ds.filter((v) => !/^EP\d+\b/i.test(String(v.meta?.name || ""))).map((v) => `${esc(v.meta?.name || "(không tên)")} <code>${esc(v.uid)}</code>`).join("<br>");
  const baoKhoa = url?.searchParams.has("khoa") ? `<p style="background:#FFFDF8;padding:12px;border-radius:8px">Đã khóa <strong>${esc(url.searchParams.get("khoa"))}</strong> video${Number(url.searchParams.get("loi")) ? `, <strong style="color:#A8522B">${esc(url.searchParams.get("loi"))} video bị lỗi</strong> (xem lại bảng bên dưới)` : ""}.</p>` : "";
  const nutKhoa = `<form method="post" action="/quan-ly/video"><button type="submit">Khóa tất cả video: chỉ phát trên mayphung.com</button></form>`;
  return html(khungTrang("Kiểm tra video", `<h1>Kiểm tra video Stream</h1>${baoKhoa}${nutKhoa}<p>Mỗi dòng là một tập trong phòng học, ghép với video trên Stream theo số EP trong tên video.</p><table><tr><th>Tập</th><th>Tên tập trong phòng học</th><th>Tên video trên Stream</th><th>Mã video</th><th>Dài</th><th>Khóa</th><th>Ghi chú</th></tr>${dong}</table>${muaLa ? `<h2>Video khác trên Stream</h2><p>${muaLa}</p>` : ""}<p><a href="/quan-ly/">← Về trang quản lý</a></p>`));
}

async function phongHoc(request, env, url) {
  const ten = url.pathname.split("/")[2] || "";
  if (!banHang.phong[ten]) return env.ASSETS.fetch(request);
  const p = banHang.phong[ten];
  const xemTruoc = (env.ADMIN_KEY && url.searchParams.get("xem") === env.ADMIN_KEY) || (await laMayDangNhap(request, env));
  if (!env.TOKEN_SECRET && !xemTruoc) return new Response(trangKhoa(p.ten), { status: 403, headers: { "content-type": "text/html; charset=utf-8" } });
  const cookieName = `chia_${ten.replace(/-/g, "_")}`;
  let e = url.searchParams.get("e");
  let k = url.searchParams.get("k");
  if (!e || !k) {
    const c = (request.headers.get("cookie") || "").split(/;\s*/).find((x) => x.startsWith(cookieName + "="));
    if (c) [e, k] = decodeURIComponent(c.slice(cookieName.length + 1)).split(".");
  }
  let email = "";
  try { email = e ? b64urlDecodeText(e) : ""; } catch { email = ""; }
  const laMay = !!xemTruoc;
  const hopLe = !laMay && env.TOKEN_SECRET && email && k && (await kyTen(env, ten, email)) === k;
  if (hopLe && (await env.DB.get(`thu-hoi:${ten}:${email.toLowerCase()}`))) {
    return new Response(trangKhoa(p.ten, "Chìa khóa này đã ngừng dùng. Nếu bạn nghĩ có nhầm lẫn, trả lời email của May để May xem giúp nhé."), { status: 403, headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex", "set-cookie": `${cookieName}=; Path=/hoc/${ten}/; Max-Age=0; Secure; HttpOnly; SameSite=Lax` } });
  }
  // Khoá có mật khẩu: người có chìa khóa vẫn phải nhập mật khẩu riêng, một lần cho mỗi máy, và mỗi người dùng được tối đa vài máy.
  // Đã nhập đúng một lần thì cả trang lẫn video đều mở, không hỏi lại.
  if (hopLe && p.canMatKhau && p.batMatKhau) {
    const gioiHan = p.gioiHanMay || 3;
    const mkCk = `mk_${ten.replace(/-/g, "_")}`;
    const khoaMay = `may:${ten}:${email.toLowerCase()}`;
    const ckMk = (request.headers.get("cookie") || "").split(/;\s*/).find((x) => x.startsWith(mkCk + "="));
    let idMay = null;
    if (ckMk) {
      const [id, sig] = decodeURIComponent(ckMk.slice(mkCk.length + 1)).split(".");
      if (id && sig && sig === (await kyThietBi(env, ten, email, id))) idMay = id;
    }
    const dsMay = (await env.DB.get(khoaMay, "json")) || [];
    if (!(idMay && dsMay.includes(idMay))) {
      let nhap = url.searchParams.get("mk");
      let guiThu = false;
      if (request.method === "POST") {
        const bd = await docBody(request);
        if (nhap == null) nhap = bd.matKhau ?? null;
        guiThu = !!bd.guiMatKhau;
      }
      if (guiThu) {
        let kq = "loi";
        try { kq = await guiMatKhauRieng(env, ten, email); } catch (er) { console.log("Lỗi gửi mật khẩu riêng", String(er)); }
        const tb = kq === "loi" ? "Mình chưa gửi được thư lúc này. Bạn thử lại sau ít phút, hoặc nhắn May giúp mình nhé." : `Mình vừa gửi mật khẩu vào email ${gonEmail(email)} (email bạn dùng lúc mua). Bạn xem cả mục Quảng cáo và Spam nhé. Thư có thể đến chậm vài phút.${kq === "gan-day" ? " (Mình mới gửi cách đây chưa lâu, bạn xem lại hộp thư trước nha.)" : ""}`;
        return new Response(trangMatKhau(p.ten, false, tb), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
      }
      if (nhap != null && (await dungMatKhau(env, ten, email, nhap))) {
        let id = idMay;
        if (!id || !dsMay.includes(id)) {
          if (dsMay.length >= gioiHan) return new Response(trangHetMay(p.ten, gioiHan), { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
          id = id || maMayMoi();
          dsMay.push(id);
          await env.DB.put(khoaMay, JSON.stringify(dsMay));
        }
        const hd = new Headers({ location: url.pathname, "cache-control": "no-store" });
        hd.append("set-cookie", `${mkCk}=${encodeURIComponent(id + "." + (await kyThietBi(env, ten, email, id)))}; Path=/hoc/${ten}/; Max-Age=${3650 * NGAY}; Secure; HttpOnly; SameSite=Lax`);
        hd.append("set-cookie", `${cookieName}=${encodeURIComponent(e + "." + k)}; Path=/hoc/${ten}/; Max-Age=${3650 * NGAY}; Secure; HttpOnly; SameSite=Lax`);
        return new Response(null, { status: 303, headers: hd });
      }
      return new Response(trangMatKhau(p.ten, nhap != null), { status: 401, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
    }
  }
  if (hopLe && request.method === "POST" && url.pathname === `/hoc/${ten}/tien-do`) return await luuTienDo(request, env, ten, email);
  if ((laMay || hopLe) && url.pathname === `/hoc/${ten}/video`) return veTokenVideo(env, ten, url.searchParams.get("bai"));
  if (laMay || hopLe) {
    const res0 = await env.ASSETS.fetch(new Request(new URL(url.pathname, url.origin), request));
    const chu = laMay ? "May đang xem trước phòng này" : `Phòng học của: ${email.toLowerCase()}`;
    const res = new HTMLRewriter()
      .on("[data-chu-phong]", { element(el) { el.removeAttribute("hidden"); el.setInnerContent(chu); el.setAttribute("data-hoc-vien", laMay ? "0" : "1"); } })
      .transform(res0);
    const out = new Response(res.body, res);
    out.headers.set("cache-control", "private, no-store");
    out.headers.set("x-robots-tag", "noindex");
    if (!laMay && url.searchParams.has("k")) {
      out.headers.append("set-cookie", `${cookieName}=${encodeURIComponent(e + "." + k)}; Path=/hoc/${ten}/; Max-Age=${3650 * NGAY}; Secure; HttpOnly; SameSite=Lax`);
    }
    return out;
  }
  return new Response(trangKhoa(p.ten), { status: 403, headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" } });
}

function trangKhoa(ten, loiRieng) {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(ten)} — May Phung</title>
<style>body{margin:0;background:#F4EBE0;color:#362A24;font:17px/1.7 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:20px}main{max-width:460px;background:#FFFDF8;padding:34px 30px;border-radius:12px}h1{font-family:Georgia,serif;color:#6E2A34;font-weight:500;margin:0 0 12px}a{color:#A8522B}</style></head>
<body><main><h1>Phòng này cần chìa khóa</h1>${loiRieng ? `<p>${esc(loiRieng)}</p>` : `<p>Bạn mở <strong>${esc(ten)}</strong> bằng đường dẫn trong email May gửi sau khi thanh toán nhé. Mỗi người có một đường dẫn riêng.</p><p>Không tìm thấy email? Xem thử mục Quảng cáo, Spam, hoặc trả lời bất kỳ email nào của May để May gửi lại.</p>`}${site.contactEmail ? `<p>Mất thư hẳn rồi? Nhắn <a href="mailto:${esc(site.contactEmail)}">${esc(site.contactEmail)}</a> kèm email bạn dùng lúc mua, May gửi lại chìa khóa cho bạn.</p>` : ""}<p><a href="/">← Về nhà May</a></p></main></body></html>`;
}

function trangHetMay(ten, soMay) {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(ten)} — May Phung</title>
<style>body{margin:0;background:#F4EBE0;color:#362A24;font:17px/1.7 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:20px}main{max-width:460px;background:#FFFDF8;padding:34px 30px;border-radius:12px}h1{font-family:Georgia,serif;color:#6E2A34;font-weight:500;margin:0 0 12px}a{color:#A8522B}</style></head>
<body><main><h1>Chìa khóa này đã dùng đủ ${soMay} máy rồi</h1><p>Mỗi người mua dùng được tối đa ${soMay} máy (điện thoại, máy tính, máy tính bảng đều tính). Mật khẩu của bạn đúng, chỉ là máy này là máy thứ ${soMay + 1}.</p><p>Bạn đổi máy mới hoặc muốn mở thêm? ${site.contactEmail ? `Trả lời email của May hoặc nhắn <a href="mailto:${esc(site.contactEmail)}">${esc(site.contactEmail)}</a> kèm email bạn dùng lúc mua,` : "Trả lời email của May,"} May mở lại cho bạn.</p><p><a href="/">← Về nhà May</a></p></main></body></html>`;
}

function trangMatKhau(ten, sai, thongBao) {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(ten)} — May Phung</title>
<style>body{margin:0;background:#F4EBE0;color:#362A24;font:17px/1.7 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:20px}main{max-width:460px;background:#FFFDF8;padding:34px 30px;border-radius:12px}h1{font-family:Georgia,serif;color:#6E2A34;font-weight:500;margin:0 0 12px}a{color:#A8522B}input{font:inherit;font-size:20px;letter-spacing:3px;text-transform:uppercase;padding:12px;border:1px solid #bbb;border-radius:8px;width:100%;box-sizing:border-box;margin:6px 0 12px}button{background:#6E2A34;color:#FBF6EE;border:0;border-radius:999px;padding:13px 26px;font:inherit;font-weight:bold;cursor:pointer}.sai{color:#A8522B}button.phu{background:#FBF6EE;color:#6E2A34;border:1px solid #6E2A34}</style></head>
<body><main><h1>Mật khẩu vào lớp</h1><p>Chào bạn, mời bạn nhập mật khẩu vào <strong>${esc(ten)}</strong>. Mật khẩu nằm trong email May gửi sau khi thanh toán, ngay dưới nút vào lớp. Bạn chỉ cần nhập một lần trên mỗi máy.</p>${sai ? '<p class="sai">Mật khẩu chưa đúng. Bạn xem lại giúp mình nhé (không phân biệt chữ hoa, chữ thường).</p>' : ""}${thongBao ? `<p class="sai">${esc(thongBao)}</p>` : ""}<form method="post" action=""><input name="matKhau" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" autofocus required><button type="submit">Vào lớp</button></form><p>Chưa có mật khẩu (ví dụ thư bạn nhận trước ngày 12/12), hoặc bạn quên mất?</p><form method="post" action=""><input type="hidden" name="guiMatKhau" value="1"><button type="submit" class="phu">Gửi mật khẩu vào email của mình</button></form>${site.contactEmail ? `<p>Vẫn chưa được? Nhắn <a href="mailto:${esc(site.contactEmail)}">${esc(site.contactEmail)}</a> kèm email bạn dùng lúc mua, May xem giúp bạn.</p>` : ""}<p><a href="/">← Về nhà May</a></p></main></body></html>`;
}

// ---------- trang quản lý ----------
async function maPhien(env) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.ADMIN_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("quan-ly-may"))).slice(0, 40);
}
async function laMayDangNhap(request, env) {
  if (!env.ADMIN_KEY) return false;
  const c = (request.headers.get("cookie") || "").split(/;\s*/).find((x) => x.startsWith("qly="));
  return !!c && c.slice(4) === (await maPhien(env));
}
const khungTrang = (tieuDe, than) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${tieuDe}</title>
<style>body{font:15px/1.6 system-ui,sans-serif;background:#F4EBE0;color:#362A24;margin:0;padding:24px}h1{color:#6E2A34;font-family:Georgia,serif;font-weight:500}table{border-collapse:collapse;width:100%;background:#FFFDF8}td,th{border-bottom:1px solid #ddd;padding:10px;text-align:left;vertical-align:top}button{margin-top:6px;background:#6E2A34;color:#fff;border:0;border-radius:99px;padding:9px 16px;cursor:pointer;font:inherit}input[type=password]{font:inherit;padding:10px;border:1px solid #bbb;border-radius:6px;width:100%;max-width:340px;box-sizing:border-box}.box{background:#FFFDF8;padding:26px;border-radius:12px;max-width:420px}a{color:#A8522B}.links a{margin-right:18px}</style></head><body>${than}</body></html>`;
const html = (b, status = 200, extra = {}) => new Response(b, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", ...extra } });

function trangDangNhap(loi) {
  return khungTrang("Đăng nhập", `<div class="box"><h1>Chào May</h1>${loi ? `<p style="color:#A8522B">${loi}</p>` : ""}<form method="post"><input type="hidden" name="hanhDong" value="dang-nhap"><label>Mật khẩu quản lý<br><input type="password" name="matKhau" autofocus required></label><br><button>Vào</button></form></div>`);
}
async function quanLy(request, env, url) {
  if (!env.ADMIN_KEY) return html(trangDangNhap("Máy chủ chưa có ADMIN_KEY trong Runtime variables. Thêm xong đợi 1 phút rồi tải lại."), 503);
  let daVao = await laMayDangNhap(request, env);
  const k = url.searchParams.get("k");
  if (!daVao && k && k === env.ADMIN_KEY) daVao = true;
  const datPhien = async () => `qly=${await maPhien(env)}; Path=/; Max-Age=${30 * NGAY}; Secure; HttpOnly; SameSite=Lax`;
  if (request.method === "POST") {
    const body = await docBody(request);
    if (body.hanhDong === "dang-nhap") {
      if (String(body.matKhau || "").trim() !== env.ADMIN_KEY.trim()) return html(trangDangNhap("Mật khẩu chưa đúng. May thử lại nhé."), 403);
      return new Response(null, { status: 303, headers: { location: "/quan-ly/", "set-cookie": await datPhien() } });
    }
    if (!daVao) return html(trangDangNhap(), 403);
    if (body.hanhDong === "gui-thu-bao-cao") {
      await guiBaoCaoTuan(env, true);
      return Response.redirect(`${url.origin}/quan-ly/?baoCao=1`, 303);
    }
    if (body.hanhDong === "gui-thu-thu-dong-hanh" && env.EMAIL_MAY) {
      // Gửi thử cả 7 thư vào Gmail của May (không cần bật công tắc), cách nhau chút để Resend không chặn
      const ds = [thuDH.thuA, ...thuDH.tuan, thuDH.thuZ, thuDH.thuZ2].filter(Boolean);
      const tenMay = await tenGuiThu(env);
      let ok = 0;
      for (let i = 0; i < ds.length; i++) {
        if (i) await new Promise((r) => setTimeout(r, 700));
        if (await guiEmail(env, { to: env.EMAIL_MAY, subject: `(Gửi thử ${i + 1}/${ds.length}) ${ds[i].tieuDe}`, html: await dungThuDH(env, TD_PHONG, env.EMAIL_MAY, ds[i], tenMay) })) ok++;
      }
      return Response.redirect(`${url.origin}/quan-ly/?thuThu=${ok}`, 303);
    }
    const boThu = { "gui-thu-so": "so", "gui-thu-ba-tuan-mua": "mua", "gui-thu-ba-tuan-test": "test" }[body.hanhDong];
    if (boThu && env.EMAIL_MAY) {
      const ok = await guiThuBo(env, boThu);
      return Response.redirect(`${url.origin}/quan-ly/?boThu=${boThu}&so=${ok}`, 303);
    }
    if (body.hanhDong === "ngung-gui") {
      const e = String(body.email || "").trim().toLowerCase();
      if (emailHopLe(e)) await luuHuyThu(env, BT_PHONG, e);
      return Response.redirect(`${url.origin}/quan-ly/?ngung=${emailHopLe(e) ? 1 : 0}`, 303);
    }
    if (body.hanhDong === "gui-qua-con-thieu" && banHang.quaTang.link && env.RESEND_API_KEY) {
      for (const e of await chuaNhanQua(env)) {
        if (!(await guiQua(env, e.email))) continue;
        e.quaGui = Date.now();
        await env.DB.put(`dk:${e.email}`, JSON.stringify(e));
        await new Promise((ok) => setTimeout(ok, 600));
      }
      return Response.redirect(`${url.origin}/quan-ly/`, 303);
    }
    if (body.hanhDong === "dang-xuat") return new Response(null, { status: 303, headers: { location: "/quan-ly/", "set-cookie": "qly=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax" } });
    const don = await env.DB.get(`don:${String(body.ma || "")}`, "json");
    if (don) {
      const khoa = `thu-hoi:${don.phong}:${don.email}`;
      if (body.hanhDong === "thu-hoi") await env.DB.put(khoa, String(Date.now()));
      else if (body.hanhDong === "mo-lai") await env.DB.delete(khoa);
      else if (body.hanhDong === "dat-lai-may" && don.phong) await env.DB.delete(`may:${don.phong}:${don.email.toLowerCase()}`);
      else if (body.hanhDong === "gui-lai" && don.trangThai === "da-nhan" && don.phong) await guiChiaKhoa(env, don);
      else if (body.hanhDong === "xac-nhan") await xacNhanDon(env, don, "May xác nhận tay");
    }
    return Response.redirect(`${url.origin}/quan-ly/`, 303);
  }
  if (!daVao) return html(trangDangNhap());
  const list = await env.DB.list({ prefix: "don:" });
  const dons = (await Promise.all(list.keys.map((x) => env.DB.get(x.name, "json")))).filter(Boolean).sort((a, b) => b.luc - a.luc);
  const dk = await env.DB.list({ prefix: "dk:" });
  const daThuHoi = new Set((await env.DB.list({ prefix: "thu-hoi:" })).keys.map((x) => x.name));
  const soMay = new Map(await Promise.all((await env.DB.list({ prefix: "may:" })).keys.map(async (x) => [x.name, ((await env.DB.get(x.name, "json")) || []).length])));
  const nutForm = (ma, hd, chu, hoi, mau) =>
    `<form method="post" style="display:inline" onsubmit="return confirm('${hoi}')"><input type="hidden" name="ma" value="${ma}"><input type="hidden" name="hanhDong" value="${hd}"><button${mau ? ` style="background:${mau}"` : ""}>${chu}</button></form> `;
  const rows = dons
    .map((d) => {
      let tt;
      if (d.trangThai === "da-nhan" && d.phong) {
        const bi = daThuHoi.has(`thu-hoi:${d.phong}:${d.email}`);
        tt = (bi ? `⛔ đã thu hồi chìa khóa<br>` : `✅ đã nhận<br><small>${esc(d.nguon || "")}</small><br>`) +
          (bi
            ? nutForm(d.ma, "mo-lai", "Mở lại", `Mở lại chìa khóa cho ${esc(d.email)}?`)
            : nutForm(d.ma, "gui-lai", "Gửi lại chìa khóa", `Gửi lại email chìa khóa cho ${esc(d.email)}?`, "#A8522B") +
              nutForm(d.ma, "thu-hoi", "Thu hồi", `Thu hồi chìa khóa của ${esc(d.email)}? Người này sẽ không vào phòng được nữa.`, "#7A6C64") +
              (banHang.phong[d.phong]?.batMatKhau ? `<br><small>🖥 ${soMay.get(`may:${d.phong}:${d.email.toLowerCase()}`) || 0}/${banHang.phong[d.phong].gioiHanMay || 3} máy</small> ` + nutForm(d.ma, "dat-lai-may", "Đặt lại máy", `Xóa danh sách máy của ${esc(d.email)}? Người này sẽ nhập lại mật khẩu trên máy mình dùng.`, "#7A6C64") : ""));
      } else if (d.trangThai === "da-nhan") {
        tt = `✅ đã nhận (đặt trước)<br><small>${esc(d.nguon || "")}</small>`;
      } else {
        tt = `chờ tiền${d.ghiChu ? `<br><small>${esc(d.ghiChu)}</small>` : ""}<br>` +
          nutForm(d.ma, "xac-nhan", "Đã nhận tiền", `Đã thấy ${tien(d.gia)} với nội dung ${d.ma} trong tài khoản? Web sẽ gửi chìa khóa cho ${esc(d.email)}.`);
      }
      return `<tr><td>${new Date(d.luc).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}</td><td><b>${d.ma}</b></td><td>${esc(d.ten)}<br><small>${tien(d.gia)}</small></td><td>${esc(d.email)}${tenNguon(d) ? `<br><small>đến từ: ${esc(tenNguon(d))}</small>` : ""}</td><td>${tt}</td></tr>`;
    })
    .join("");
  const thieu = ["TOKEN_SECRET", "RESEND_API_KEY", "SEPAY_API_KEY"].filter((x) => !env[x]);
  const dsEmail = (await Promise.all(dk.keys.slice(0, 50).map((x) => env.DB.get(x.name, "json")))).filter(Boolean).sort((a, b) => b.luc - a.luc);
  // Bao nhiêu người mua đã đồng ý nhận thư 3 tuần
  const nguoiMua = new Map();
  for (const d of dons) if (d.trangThai === "da-nhan" && [TD_PHONG, SO_PHONG].includes(d.phong)) nguoiMua.set(d.email.toLowerCase(), [...(nguoiMua.get(d.email.toLowerCase()) || []), d]);
  const soDongY = (await Promise.all([...nguoiMua].map(([e, ds]) => dongYNhanThu(env, e, ds)))).filter(Boolean).length;
  const daHuy = await dsHuyThu(env);
  const tenThu = { [TD_PHONG]: "thư khóa học", [SO_PHONG]: "thư sổ", [BT_PHONG]: "thư 3 tuần (hoặc May tự thêm)" };
  const than = `<h1>Đơn hàng</h1>
<div class="box" style="max-width:640px;margin:0 0 22px"><h2 style="color:#6E2A34;font-family:Georgia,serif;font-weight:500;margin:0 0 8px">Xem phòng học như học viên</h2>
<p style="margin:0 0 12px">Bấm là vào thẳng, không cần mua, không tạo đơn. Đầu phòng sẽ có dòng "May đang xem trước phòng này" (học viên thì thấy email của họ ở chỗ đó). Người khác bấm link này vẫn bị khoá.</p>
<p class="links">${Object.entries(banHang.phong).map(([ma, p]) => `<a href="${p.duongDan}" target="_blank" rel="noopener">Phòng ${esc(p.ten)} ↗</a>`).join("")}</p>
<p style="margin:12px 0 0"><small>Muốn sửa lời chào, tên tập, video: mở <a href="https://app.pagescms.org/Mayphung/maybejoy/main" target="_blank" rel="noopener">Pages CMS</a>, chọn mục <b>🎓 Phòng học</b>. Mô tả từng tập và tên chặng nằm ở mục <b>🎓 Trang bán khóa Cáu xong mới tiếc</b> (sửa một chỗ, trang bán và phòng học cùng đổi). Lưu xong đợi 2 phút rồi tải lại phòng.</small></p></div>
${thieu.length ? `<p style="color:#A8522B">Máy chủ còn thiếu: ${thieu.join(", ")}</p>` : `<p>✅ Đủ khóa: thanh toán, gửi email, phòng học.</p>`}
<p>${dons.filter((d) => d.trangThai === "da-nhan").length} đơn đã thanh toán · ${dk.keys.length} email đăng ký
</p>
<table><tr><th>Lúc</th><th>Mã</th><th>Món</th><th>Email</th><th>Trạng thái</th></tr>${rows || '<tr><td colspan="5">Chưa có đơn nào.</td></tr>'}</table>
<form method="post"><input type="hidden" name="hanhDong" value="gui-thu-bao-cao"><p>${url.searchParams.get("baoCao") ? "✅ Đã gửi thư báo cáo thử về " + esc(env.EMAIL_MAY) + ". " : ""}Thư báo cáo tự gửi mỗi thứ Hai lúc 8 giờ sáng. <button>Gửi thử ngay</button></p></form>
<form method="post" onsubmit="return confirm('Gửi 8 thư đồng hành thử vào Gmail của May?')"><input type="hidden" name="hanhDong" value="gui-thu-thu-dong-hanh"><p>${url.searchParams.get("thuThu") ? "✅ Đã gửi " + esc(url.searchParams.get("thuThu")) + " thư thử về " + esc(env.EMAIL_MAY) + ". " : ""}Thư đồng hành cho người mua khóa: ${thuDH.bat ? "đang BẬT" : "đang TẮT (chưa gửi cho ai)"}. <button>Gửi thử 8 thư vào Gmail của May</button></p></form>
${[["so", "gui-thu-so", "Thư mỗi tuần cho người mua sổ Căn nhà bên trong", thuSo.bat, thuSo.tuan], ["mua", "gui-thu-ba-tuan-mua", `Thư 3 tuần một lần cho người đã mua khóa hoặc sổ (${soDongY}/${nguoiMua.size} người đã đồng ý nhận bài viết, chỉ gửi cho những người này)`, thuBT.batMua, thuBT.mua], ["test", "gui-thu-ba-tuan-test", "Thư 3 tuần một lần cho người làm bài test", thuBT.batTest, thuBT.test]].map(([ma, hd, ten, bat, ds]) =>
  `<form method="post" onsubmit="return confirm('Gửi ${ds.length} thư thử vào Gmail của May?')"><input type="hidden" name="hanhDong" value="${hd}"><p>${url.searchParams.get("boThu") === ma ? "✅ Đã gửi " + esc(url.searchParams.get("so")) + " thư thử về " + esc(env.EMAIL_MAY) + ". " : ""}${ten}: ${bat ? "đang BẬT" : "đang TẮT (chưa gửi cho ai)"}. <button>Gửi thử ${ds.length} thư vào Gmail của May</button></p></form>`).join("\n")}
<form method="post"><input type="hidden" name="hanhDong" value="ngung-gui"><p>${url.searchParams.get("ngung") === "1" ? "✅ Đã ngừng gửi cho người này. " : url.searchParams.get("ngung") === "0" ? "Email chưa đúng, May xem lại nhé. " : ""}Có người trả lời "hủy"? Dán email của họ vào đây để ngừng mọi thư nhắc và thư 3 tuần: <input type="email" name="email" required style="font:inherit;padding:8px;border:1px solid #bbb;border-radius:6px"> <button>Ngừng gửi</button></p></form>
<h2 style="color:#6E2A34;font-family:Georgia,serif;font-weight:500;margin-top:34px">Email đã hủy nhận thư (${daHuy.length})</h2>
<p>Web tự lưu và không gửi thư tự động nào cho những email này nữa. Thư đơn hàng và chìa khóa vẫn gửi khi cần.</p>
<table><tr><th>Lúc</th><th>Email</th><th>Hủy từ</th></tr>${daHuy.map((x) => `<tr><td>${x.luc ? new Date(x.luc).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "trước 23/12/2026"}</td><td>${esc(x.email)}</td><td>${esc(x.phong.map((p) => tenThu[p] || p).join(", "))}</td></tr>`).join("") || '<tr><td colspan="3">Chưa có ai.</td></tr>'}</table>
<h2 style="color:#6E2A34;font-family:Georgia,serif;font-weight:500;margin-top:34px">Email đăng ký</h2>
<p><a href="/quan-ly/email.csv">Tải danh sách email (file CSV, nhập được vào Kit, đã bỏ người hủy nhận thư)</a></p>
${await (async () => {
  if (!banHang.quaTang.link || !env.RESEND_API_KEY) return "";
  const n = (await chuaNhanQua(env)).length;
  return n ? `<form method="post" onsubmit="return confirm('Gửi sổ tay ${esc(banHang.quaTang.ten)} cho ${n} người đã đăng ký nhận quà nhưng chưa nhận được?')"><input type="hidden" name="hanhDong" value="gui-qua-con-thieu"><p>${n} người đăng ký nhận sổ tay từ trước khi có file, chưa nhận được thư. <button>Gửi sổ tay cho ${n} người này</button></p></form>` : "<p>✅ Ai đăng ký nhận quà cũng đã được gửi.</p>";
})()}
<table><tr><th>Lúc</th><th>Email</th><th>Ô nào</th></tr>${dsEmail.map((e) => `<tr><td>${new Date(e.luc).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}</td><td>${esc(e.email)}</td><td>${e.loai.map((l) => (l === "qua" ? "sổ tay quà tặng" : l === "kiem-tra" ? "bài kiểm tra" : l === "sales" ? "yeswithmay (người làm sales)" : "nhận bài mới")).join(", ")}</td></tr>`).join("") || '<tr><td colspan="3">Chưa có ai.</td></tr>'}</table>
${await phanKiemTra(env)}
<form method="post" style="margin-top:28px"><input type="hidden" name="hanhDong" value="dang-xuat"><button style="background:#7A6C64">Đăng xuất</button></form>`;
  return html(khungTrang("Quản lý đơn", than), 200, k ? { "set-cookie": await datPhien() } : {});
}


async function phanKiemTra(env) {
  const dem = await soLieuKt(env);
  const lh = await dsLienHe(env, 200);
  const h2 = (t) => `<h2 style="color:#6E2A34;font-family:Georgia,serif;font-weight:500;margin-top:34px">${t}</h2>`;
  const hang = (kiemTra.bai || []).map((b) => {
    const bd = dem[`${b.ma}:_bat-dau`] || 0, xong = dem[`${b.ma}:_xong`] || 0, lien = dem[`${b.ma}:_lien-he`] || 0;
    const pt = (a, c) => (c ? ` <small>(${Math.round((a / c) * 100)}%)</small>` : "");
    const kq = (b.ketQua || []).map((r) => `${esc(r.ten)}: <b>${dem[`${b.ma}:${r.ma}`] || 0}</b>`).join("<br>");
    return `<tr><td><b>${esc(b.ten)}</b>${b.hien === false ? "<br><small>đang ẩn</small>" : ""}<br><a href="/kiem-tra/${b.ma}/">mở bài</a></td><td>${bd}</td><td>${xong}${pt(xong, bd)}</td><td>${lien}${pt(lien, xong)}</td><td>${kq}</td></tr>`;
  }).join("");
  const dong = lh.slice(0, 100).map((x) => `<tr><td>${new Date(x.luc).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })}</td><td>${esc(tenBai(x.bai))}</td><td>${esc(tenKq(x.bai, x.kq))}${x.phu ? `<br><small>cũng khá giống: ${esc(tenKq(x.bai, x.phu))}</small>` : ""}</td><td>${esc(x.email)}${x.zalo ? `${x.email ? "<br>" : ""}Zalo: ${esc(x.zalo)}` : ""}</td></tr>`).join("");
  return `${h2("Bài kiểm tra")}
<p>Bắt đầu → làm xong → để lại email/Zalo. Câu trả lời được lưu ẩn danh.</p>
<table><tr><th>Bài</th><th>Bắt đầu</th><th>Làm xong</th><th>Để lại liên hệ</th><th>Kết quả</th></tr>${hang}</table>
${h2("Người để lại liên hệ sau bài kiểm tra")}
<p><a href="/quan-ly/kiem-tra.csv">Tải danh sách (file CSV, có cả kết quả từng người)</a></p>
<table><tr><th>Lúc</th><th>Bài</th><th>Kết quả</th><th>Liên hệ</th></tr>${dong || '<tr><td colspan="4">Chưa có ai.</td></tr>'}</table>`;
}

async function docBody(request) {
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) return (await request.json().catch(() => ({}))) || {};
  const fd = await request.formData().catch(() => null);
  return fd ? Object.fromEntries(fd) : {};
}

// ---------- Thư đồng hành cho người mua khóa Cáu xong mới tiếc ----------
// Công tắc: thuDongHanh.json → "bat". Nội dung từng thư nằm trong file đó để May sửa trong Pages CMS.
// Thư A: khoảng 1 giờ sau khi mua. Thư tuần 1 đến 5: ngày 7, 14, 21, 28, 35, lúc 8 giờ tối giờ Việt Nam.
// Thư Z: ngay khi người học đánh dấu xong cả khóa. Thư Z2 (bộ kit): 7 ngày sau thư Z. Trạng thái mỗi người: dh:<phòng>:<email> = { n } (n: 0 = thư A, 1 đến 5 = thư tuần, 6 = thư Z, 7 = thư Z2).
const TD_PHONG = "emotion-course";
const TD_SO_TAP = (khoaHoc.emotionCourse?.bai || []).length || 15;

async function linkHuyThu(env, phong, email) {
  return `${SITE}/api/huy-thu?p=${phong}&e=${b64urlText(email.toLowerCase())}&k=${await kyTen(env, "huy-thu:" + phong, email)}`;
}
// Dòng cuối mỗi thư tự động. Chữ lấy từ ô chuHuy; cụm "nút này" thành link ngừng nhận, không có cụm đó thì cả dòng là link
function dongHuyThu(link, chu) {
  const mo = `<a href="${esc(link)}" style="color:${THU.may.phu};text-decoration:underline">`;
  const c = esc(chu || "Hãy nhấn nút này nếu bạn không muốn nhận thư từ May nữa nha");
  const dong = c.includes("nút này") ? c.replace("nút này", () => `${mo}nút này</a>`) : `${mo}${c}</a>`;
  return `<p style="font-size:13px;color:${THU.may.phu};margin:8px 0 0">${dong}</p>`;
}
async function dungThuDH(env, phong, email, thu, ten = "") {
  const link = await linkPhong(env, phong, email);
  const noi = String(thu.noiDung || "").replace(/^\{ten\} ơi,/, () => (ten ? `${ten} ơi,` : "Chào bạn,"));
  let noi2 = noi;
  if (noi2.includes("{linkKit}")) noi2 = noi2.replace(/\{linkKit\}/g, `${SITE}/hoc/${phong}/bo-kit/?e=${b64urlText(email.toLowerCase())}&k=${await kyTen(env, phong, email)}`);
  if (noi2.includes("{sotay}")) {
    // Dòng giới thiệu sổ: chỉ hiện với người chưa mua sổ
    const daMua = ((await env.DB.get(`mua:${email.toLowerCase()}`, "json")) || []).includes("soi-chieu");
    noi2 = noi2.split("\n").filter((l) => !(daMua && l.startsWith("{sotay}"))).map((l) => l.replace(/^\{sotay\}/, "")).join("\n");
  }
  const [truoc, sau] = noi2.split(/\n?\{nut\}\n?/);
  const nutHtml = nut(link, thu.nutChu || thuDH.nutTuan || "Vào phòng học");
  const than = doan(truoc) + nutHtml + (sau ? doan(sau) : "");
  const chan = dongHuyThu(await linkHuyThu(env, phong, email), thu.chuHuy || thuDH.chuHuy);
  return khungEmail(than, THU.may, chan);
}
const conChuTam = (thu) => /[\[\]]|TODO/.test((String(thu.noiDung || "") + String(thu.tieuDe || "")).replace(/\[[^\]]+\]\([^)\s]+\)/g, ""));
async function guiThuDH(env, phong, email, thu, ten = "") {
  // Còn ngoặc vuông hay chữ tạm thì không gửi
  if (conChuTam(thu)) { console.log("Thư đồng hành còn chữ tạm, chưa gửi"); return false; }
  return guiEmail(env, { to: email, subject: thu.tieuDe, html: await dungThuDH(env, phong, email, thu, ten) });
}
// Bấm ngừng nhận ở bất kỳ thư nào thì ngừng hết thư nhắc và thư 3 tuần (thư đơn hàng, chìa khóa vẫn gửi)
const thuDHBiChan = async (env, phong, email) =>
  (await Promise.all([`thu-hoi:${phong}:${email}`, ...[TD_PHONG, SO_PHONG, BT_PHONG].map((p) => `huy-thu:${p}:${email}`)].map((k) => env.DB.get(k)))).some(Boolean);
// Lưu người đã ngừng nhận (không hết hạn), kèm lúc bấm để trang quản lý hiện ngày
const luuHuyThu = (env, phong, email) => env.DB.put(`huy-thu:${phong}:${email.toLowerCase()}`, "1", { metadata: { luc: Date.now() } });
// Mỗi email một dòng, mới nhất trước. Bản ghi trước 23/12/2026 không có ngày
async function dsHuyThu(env) {
  const ds = new Map();
  for (const k of await khoaKV(env, "huy-thu:")) {
    const [, phong, ...e] = k.name.split(":");
    const email = e.join(":").toLowerCase(), x = ds.get(email) || { email, luc: 0, phong: [] };
    x.luc = Math.max(x.luc, k.metadata?.luc || 0);
    x.phong.push(phong);
    ds.set(email, x);
  }
  return [...ds.values()].sort((a, b) => b.luc - a.luc);
}
// Danh sách chặn, đọc một lần cho cả lượt chạy
async function dsChan(env) {
  const huy = new Set((await dsHuyThu(env)).map((x) => x.email));
  const thuHoi = new Set((await khoaKV(env, "thu-hoi:")).map((k) => k.name.toLowerCase()));
  return { huy, thuHoi, chan: (phong, email) => huy.has(email) || thuHoi.has(`thu-hoi:${phong}:${email}`) };
}
// Mỗi người nhận tối đa một thư tự động trong 48 giờ. Chưa đủ thì để hôm sau, không gửi dồn.
// (Trừ thư chào sau khi mua và thư chúc mừng học xong: gửi ngay theo việc người học vừa làm.) Chừa 1 giờ vì giờ chạy có thể xê xích.
async function vuaNhanThu(env, email, bayGio) {
  const ds = await Promise.all([`dh:${TD_PHONG}:${email}`, `dh:${SO_PHONG}:${email}`, `bt:${email}`].map((k) => env.DB.get(k, "json")));
  return ds.some((x) => x && bayGio - (x.luc || 0) < 47 * 3600000);
}

async function guiThuZ(env, phong, email) {
  email = email.toLowerCase();
  if (!thuDH.bat || (await thuDHBiChan(env, phong, email))) return false;
  const khoa = `dh:${phong}:${email}`;
  const st = (await env.DB.get(khoa, "json")) || { n: -1 };
  if (st.n >= 6) return false;
  const ok = await guiThuDH(env, phong, email, thuDH.thuZ, (await env.DB.get(`goi:${email}`)) || "");
  if (ok) await env.DB.put(khoa, JSON.stringify({ n: 6, luc: Date.now() }));
  return ok;
}

// Học viên đánh dấu "Mình xem xong tập này rồi": lưu danh sách tập đã xem (chỉ thêm, không bớt)
async function luuTienDo(request, env, phong, email) {
  const bd = await docBody(request);
  const moi = String(bd.ds || "").split(",").map((x) => parseInt(x, 10)).filter((x) => Number.isInteger(x) && x >= 0 && x < TD_SO_TAP);
  const khoa = `td:${phong}:${email.toLowerCase()}`;
  const cu = (await env.DB.get(khoa, "json")) || [];
  const gop = [...new Set([...cu, ...moi])].sort((a, b) => a - b);
  if (gop.length !== cu.length) await env.DB.put(khoa, JSON.stringify(gop));
  if (gop.length >= TD_SO_TAP && cu.length < TD_SO_TAP && phong === TD_PHONG) {
    try { await guiThuZ(env, phong, email); } catch (e) { console.log("Lỗi gửi thư Z", String(e)); }
  }
  return json({ ok: true, so: gop.length });
}

async function huyThu(request, env, url) {
  const p = url.searchParams.get("p") || "";
  let email = "";
  try { email = b64urlDecodeText(url.searchParams.get("e") || ""); } catch { email = ""; }
  const k = url.searchParams.get("k") || "";
  const baTuan = p === BT_PHONG;
  if (!(banHang.phong[p] || baTuan) || !email || !env.TOKEN_SECRET || (await kyTen(env, "huy-thu:" + p, email)) !== k) {
    return html(khungTrang("Thư nhắc", "<h1>Link này chưa đúng</h1><p>Bạn trả lời email của May, May sẽ ngừng gửi giúp bạn nhé.</p>"), 400);
  }
  if (request.method === "POST") {
    await luuHuyThu(env, p, email);
    return html(khungTrang("Thư nhắc", baTuan
      ? "<h1>May đã ngừng gửi thư</h1><p>Cảm ơn bạn đã đọc thư của May. Khi nào nhớ, bạn cứ ghé mayphung.com chơi nhé.</p>"
      : "<h1>May đã ngừng gửi thư nhắc và bài viết</h1><p>Phòng học của bạn vẫn mở như cũ. Khi nào cần, bạn cứ ghé nhé.</p>"));
  }
  if (baTuan) return html(khungTrang("Thư của May", `<h1>Ngừng nhận thư?</h1><p>May sẽ không gửi bài viết, video hay thư nhắc cho ${esc(gonEmail(email))} nữa.</p><form method="post"><button>Ừ, ngừng gửi nhé</button></form>`));
  return html(khungTrang("Thư nhắc", `<h1>Ngừng nhận thư nhắc?</h1><p>May sẽ không gửi thư nhắc hay bài viết cho ${esc(gonEmail(email))} nữa. Phòng học của bạn vẫn mở.</p><form method="post"><button>Ừ, ngừng gửi nhé</button></form>`));
}

// Chạy mỗi giờ. Gửi tối đa 40 thư mỗi lần, để không vượt giới hạn Resend miễn phí
async function chayThuDongHanh(env, bayGio = Date.now()) {
  if (!thuDH.bat) return 0;
  const tu = thuDH.tuNgay ? Date.parse(thuDH.tuNgay + "T00:00:00+07:00") : 0;
  const gioVN = new Date(bayGio + 7 * 3600 * 1000).getUTCHours();
  const { chan } = await dsChan(env);
  let gui = 0, cursor;
  do {
    const l = await env.DB.list({ prefix: "don:", cursor });
    for (const k of l.keys) {
      if (gui >= 40) return gui;
      const don = await env.DB.get(k.name, "json");
      if (!don || don.trangThai !== "da-nhan" || don.phong !== TD_PHONG || !don.nhanLuc || don.nhanLuc < tu || !emailHopLe(don.email)) continue;
      const tuoi = (bayGio - don.nhanLuc) / 3600000;
      const email = don.email.toLowerCase();
      if (chan(TD_PHONG, email)) continue;
      const khoa = `dh:${TD_PHONG}:${email}`;
      const st = (await env.DB.get(khoa, "json")) || { n: -1 };
      if (st.n >= 7) continue;
      if (st.n === 6) {
        // Thư Z2 (lời nhắn tiếp tục hành trình + bộ kit): 7 ngày sau thư Z, lúc 8 giờ tối
        if (gioVN === 20 && thuDH.thuZ2 && bayGio - (st.luc || 0) >= 7 * 24 * 3600000 && !(await vuaNhanThu(env, email, bayGio))) {
          try { if (await guiThuDH(env, TD_PHONG, email, thuDH.thuZ2, (await env.DB.get(`goi:${email}`)) || "")) { await env.DB.put(khoa, JSON.stringify({ n: 7, luc: bayGio })); gui++; } } catch (e) { console.log("Lỗi thư Z2", String(e)); }
        }
        continue;
      }
      if (tuoi > 24 * 50) continue;
      const td = (await env.DB.get(`td:${TD_PHONG}:${email}`, "json")) || [];
      let thu = null, n = st.n;
      if (td.length >= TD_SO_TAP) { thu = thuDH.thuZ; n = 6; }
      else if (st.n < 0 && tuoi >= 1 && tuoi < 168 && gioVN >= 7 && gioVN <= 22) { thu = thuDH.thuA; n = 0; } // thư chào không gửi lúc nửa đêm
      else if (gioVN === 20) {
        const tuan = Math.min(5, Math.floor(tuoi / 168));
        if (tuan >= 1 && st.n < tuan && !(await vuaNhanThu(env, email, bayGio))) { thu = thuDH.tuan[tuan - 1]; n = tuan; }
      }
      if (!thu) continue;
      try {
        if (await guiThuDH(env, TD_PHONG, email, thu, don.hoTen || "")) { await env.DB.put(khoa, JSON.stringify({ n, luc: bayGio })); gui++; }
      } catch (e) { console.log("Lỗi thư đồng hành", don.ma, String(e)); }
    }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return gui;
}

// ---------- Thư mỗi tuần cho người mua sổ Căn nhà bên trong ----------
// Công tắc: thuSo.json → "bat". 5 thư, ngày 7, 14, 21, 28, 35, lúc 8 giờ tối. Trạng thái: dh:soi-chieu:<email> = { n, luc } (n: 1 đến 5).
const SO_PHONG = "soi-chieu";
const thuSoDu = (thu) => ({ ...thu, nutChu: thuSo.nutTuan, chuHuy: thuSo.chuHuy });

// Người mua chỉ nhận thư 3 tuần khi đã đồng ý: đánh dấu ô lúc mua, đăng ký nhận bài mới hay sổ tay, để lại email ở bài test,
// hoặc bấm link mời trong thư. Mỗi cách đều có thời điểm và phiên bản chính sách lưu kèm (don.nhanThu, dk.dongY).
async function dongYNhanThu(env, email, dons = []) {
  if (dons.some((d) => d.nhanThu)) return true;
  const dk = await env.DB.get(`dk:${email}`, "json");
  return !!dk && (dk.loai || []).some((l) => ["chung", "qua", "kiem-tra"].includes(l));
}
// Dòng {daNhan} chỉ hiện với người đã đồng ý nhận thư 3 tuần, dòng {moiNhan} chỉ hiện với người chưa. Thư 3 tuần còn tắt thì ẩn cả hai
async function dienMoiNhan(env, thu, email, daDongY, guiThu = false) {
  const giu = !(thuBT.batMua || guiThu) ? "" : daDongY ? "{daNhan}" : "{moiNhan}";
  const link = `${SITE}/api/nhan-thu?e=${b64urlText(email)}&k=${await kyTen(env, "nhan-thu", email)}`;
  const noiDung = String(thu.noiDung || "").split("\n").filter((l) => !/^\{(daNhan|moiNhan)\}/.test(l) || (giu && l.startsWith(giu)))
    .map((l) => l.replace(/^\{(daNhan|moiNhan)\}/, "").replace("{linkNhan}", link)).join("\n");
  return { ...thu, noiDung };
}
async function nhanThu(request, env, url) {
  let email = "";
  try { email = b64urlDecodeText(url.searchParams.get("e") || "").toLowerCase(); } catch { email = ""; }
  if (!emailHopLe(email) || !env.TOKEN_SECRET || (await kyTen(env, "nhan-thu", email)) !== url.searchParams.get("k")) {
    return html(khungTrang("Thư của May", "<h1>Link này chưa đúng</h1><p>Bạn trả lời email của May, May thêm bạn vào giúp nhé.</p>"), 400);
  }
  if (request.method === "POST") {
    const k = `dk:${email}`;
    const cu = (await env.DB.get(k, "json")) || { email, luc: Date.now(), loai: [] };
    if (!cu.loai.includes("chung")) cu.loai.push("chung");
    cu.dongY = dongY();
    await env.DB.put(k, JSON.stringify(cu));
    // Link mời chỉ có ở thư cuối của sổ, nên gỡ luôn lệnh ngừng thư sổ: loạt đó đã xong, không có thư nhắc nào gửi lại
    for (const p of [BT_PHONG, SO_PHONG]) if (await env.DB.get(`huy-thu:${p}:${email}`)) await env.DB.delete(`huy-thu:${p}:${email}`);
    return html(khungTrang("Thư của May", "<h1>Xong rồi nè!</h1><p>Chừng ba tuần nữa May gửi bạn bài đầu tiên nhé.</p>"));
  }
  return html(khungTrang("Thư của May", `<h1>Nhận bài viết của May?</h1><p>Chừng ba tuần một lần, May gửi một bài viết hoặc video tới ${esc(gonEmail(email))}. Bạn ngừng nhận lúc nào cũng được. <a href="/chinh-sach-bao-mat/">Chính sách bảo mật</a></p><form method="post"><button>Ừ, gửi mình nhé</button></form>`));
}

async function chayThuSo(env, bayGio = Date.now(), toiDa = 40) {
  if (!thuSo.bat || new Date(bayGio + 7 * 3600 * 1000).getUTCHours() !== 20) return 0;
  const tu = thuSo.tuNgay ? Date.parse(thuSo.tuNgay + "T00:00:00+07:00") : 0;
  const { chan } = await dsChan(env);
  let gui = 0;
  for (const don of await lietKe(env, "don:")) {
    if (gui >= toiDa) break;
    if (don.trangThai !== "da-nhan" || don.phong !== SO_PHONG || !don.nhanLuc || don.nhanLuc < tu || !emailHopLe(don.email)) continue;
    const ngay = (bayGio - don.nhanLuc) / (NGAY * 1000);
    const tuan = Math.min(5, Math.floor(ngay / 7));
    if (tuan < 1 || ngay > 50) continue;
    const email = don.email.toLowerCase();
    if (chan(SO_PHONG, email)) continue;
    const khoa = `dh:${SO_PHONG}:${email}`;
    const st = (await env.DB.get(khoa, "json")) || { n: 0 };
    // Chưa nhận thư nào mà đã tới tuần cuối (mua từ trước khi bật thư): bỏ qua, vì thư 5 là lời kết của cả loạt
    if (tuan === 5 && !st.n) continue;
    // Người mua từ trước, mới bật thư giữa chừng: hai thư vẫn cách nhau ít nhất 5 ngày rưỡi
    if (st.n >= tuan || bayGio - (st.luc || 0) < 5.5 * NGAY * 1000 || (await vuaNhanThu(env, email, bayGio))) continue;
    try {
      const thu = await dienMoiNhan(env, thuSoDu(thuSo.tuan[tuan - 1]), email, await dongYNhanThu(env, email, [don]));
      if (await guiThuDH(env, SO_PHONG, email, thu, don.hoTen || "")) { await env.DB.put(khoa, JSON.stringify({ n: tuan, luc: bayGio })); gui++; }
    } catch (e) { console.log("Lỗi thư sổ", don.ma, String(e)); }
  }
  return gui;
}

// ---------- Thư 3 tuần một lần: một bài viết hoặc một video ----------
// Nội dung và công tắc: thuBaTuan.json. "batMua" cho người đã mua khóa hoặc sổ (bắt đầu sau khi hết thư riêng của món đó),
// "batTest" cho người làm bài test có để lại email. Chạy lúc 7 giờ tối, mỗi ngày tối đa 40 thư, ai chờ lâu nhất gửi trước.
// Trạng thái: bt:<email> = { luc, da: [mã bài đã gửi] }, metadata { luc }. Mã bài lấy từ link, nên không ai nhận một bài hai lần,
// kể cả khi người làm test sau này mua hàng. Hết thư thì đứng yên; May thêm thư mới vào danh sách là chạy tiếp.
// Ngừng nhận: huy-thu:ba-tuan:<email>. Ai đã ngừng nhận thư nào, hay bị thu hồi chìa khóa (hoàn tiền), thì cũng không nhận thư này.
const BT_PHONG = "ba-tuan";
const maBaiBT = (thu) => String(thu.link || "").replace(/[?#].*$/, "").split("/").filter(Boolean).pop() || "";
const thuBTDung = (thu) => /^https:\/\/\S+$/.test(thu.link || "") && !!thu.tieuDe && !!thu.noiDung && !conChuTam(thu);
const hopBaiTest = (thu, bai) => { const c = String(thu.bai || "").split(",").map((x) => x.trim()).filter(Boolean); return !c.length || c.some((x) => bai.has(x)); };

async function guiThuBT(env, email, thu, ten = "", dau = "") {
  if (!thuBTDung(thu)) { console.log("Thư 3 tuần thiếu link hoặc còn chữ tạm, chưa gửi", thu.tieuDe); return false; }
  const huy = await linkHuyThu(env, BT_PHONG, email);
  const [truoc, sau] = String(thu.noiDung).replace(/^\{ten\} ơi,/, () => (ten ? `${ten} ơi,` : "Chào bạn,")).split(/\n?\{nut\}\n?/);
  const than = doan(truoc) + nut(thu.link, thu.nutChu || "Đọc bài này") + (sau ? doan(sau) : "");
  const chan = dongHuyThu(huy, thuBT.chuHuy);
  return guiEmail(env, {
    to: email, subject: dau + thu.tieuDe, html: khungEmail(than, THU.may, chan),
    headers: { "List-Unsubscribe": `<${huy}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });
}

async function khoaKV(env, prefix) {
  const out = [];
  let cursor;
  do {
    const l = await env.DB.list({ prefix, cursor });
    out.push(...l.keys);
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return out;
}

async function chayThuBaTuan(env, bayGio = Date.now()) {
  if (!(thuBT.batMua || thuBT.batTest) || new Date(bayGio + 7 * 3600 * 1000).getUTCHours() !== 19) return 0;
  const MS = NGAY * 1000;
  const cach = Math.max(14, Number(thuBT.ngayCach) || 21) * MS;
  const { huy, thuHoi } = await dsChan(env);
  const chan = new Set([...huy, ...[...thuHoi].map((k) => k.split(":").slice(2).join(":"))]);
  const lucBT = new Map((await khoaKV(env, "bt:")).map((k) => [k.name.slice(3), k.metadata?.luc || 0]));

  // Người mua: chỉ khi mọi chuỗi thư riêng của họ đã xong (đủ 5 thư tuần, hoặc đã quá 50 ngày từ lúc mua)
  const mua = new Map();
  for (const don of await lietKe(env, "don:")) {
    if (don.trangThai !== "da-nhan" || ![TD_PHONG, SO_PHONG].includes(don.phong) || !emailHopLe(don.email)) continue;
    const email = don.email.toLowerCase();
    const m = mua.get(email) || { ten: "", don: [] };
    if (don.hoTen) m.ten = don.hoTen;
    m.don.push(don);
    mua.set(email, m);
  }
  const cho = [];
  if (thuBT.batMua) for (const [email, m] of mua) {
    if (chan.has(email) || (lucBT.get(email) || 0) + cach - MS / 12 > bayGio) continue;
    let xong = true, moc = lucBT.get(email) || 0;
    for (const don of m.don) {
      const st = (await env.DB.get(`dh:${don.phong}:${email}`, "json")) || { n: 0, luc: 0 };
      if (st.n < 5 && bayGio - (don.nhanLuc || 0) <= 50 * MS) { xong = false; break; }
      moc = Math.max(moc, st.luc || 0);
    }
    if (xong && moc + cach - MS / 12 <= bayGio && (await dongYNhanThu(env, email, m.don))) cho.push({ email, ten: m.ten, tu: moc + cach, ds: thuBT.mua || [] });
  }

  // Người làm test: thư đầu sau bài test gần nhất ít nhất 14 ngày. Ai đã mua thì theo danh sách người mua
  if (thuBT.batTest) {
    const tuTest = thuBT.tuNgayTest ? Date.parse(thuBT.tuNgayTest + "T00:00:00+07:00") : 0;
    const nguoi = new Map();
    for (const x of await dsLienHe(env, 100000)) {
      const email = String(x.email || "").toLowerCase();
      if (!emailHopLe(email) || mua.has(email) || chan.has(email) || x.luc < tuTest) continue;
      const n = nguoi.get(email) || { luc: 0, bai: new Set() };
      n.luc = Math.max(n.luc, x.luc || 0);
      n.bai.add(x.bai);
      nguoi.set(email, n);
    }
    for (const [email, n] of nguoi) {
      const tu = Math.max(n.luc + (Number(thuBT.ngayDauTest) || 14) * MS, lucBT.has(email) ? lucBT.get(email) + cach : 0);
      if (tu - MS / 12 <= bayGio) cho.push({ email, ten: "", tu, ds: (thuBT.test || []).filter((t) => hopBaiTest(t, n.bai)) });
    }
  }

  let gui = 0, loi = 0;
  for (const c of cho.sort((a, b) => a.tu - b.tu)) {
    if (gui >= 40 || loi >= 3) break;
    const khoa = `bt:${c.email}`;
    const cu = await env.DB.get(khoa, "json");
    const da = cu?.da || [];
    const thu = c.ds.find((t) => thuBTDung(t) && !da.includes(maBaiBT(t)));
    if (!thu) continue;
    if (gui || loi) await new Promise((r) => setTimeout(r, 600));
    // Ghi trước rồi mới gửi: nếu kho dữ liệu hết lượt ghi thì dừng luôn, không ai bị nhận trùng thư
    await env.DB.put(khoa, JSON.stringify({ luc: bayGio, da: [...da, maBaiBT(thu)] }), { metadata: { luc: bayGio } });
    let ok = false;
    try { ok = await guiThuBT(env, c.email, thu, c.ten); } catch (e) { console.log("Lỗi thư 3 tuần", String(e)); }
    if (ok) { gui++; continue; }
    loi++;
    if (cu) await env.DB.put(khoa, JSON.stringify(cu), { metadata: { luc: cu.luc } });
    else await env.DB.delete(khoa);
  }
  return gui;
}

// Gửi thử một bộ thư ("so", "mua", "test") vào Gmail của May, không cần bật công tắc
// Thư thử xưng đúng tên May đã điền khi đặt mua, giống hệt thư thật; chưa có tên thì "Chào bạn,"
const tenGuiThu = async (env) => (await env.DB.get(`goi:${String(env.EMAIL_MAY || "").toLowerCase()}`)) || "";
async function guiThuBo(env, bo, toiDa = Infinity) {
  const may = String(env.EMAIL_MAY || "").toLowerCase();
  if (!may) return 0;
  const ds = (bo === "so" ? thuSo.tuan : thuBT[bo]) || [];
  const tenMay = await tenGuiThu(env);
  let ok = 0;
  for (let i = 0; i < Math.min(ds.length, toiDa); i++) {
    if (i) await new Promise((r) => setTimeout(r, 700));
    const dau = `(Gửi thử ${{ so: "sổ", mua: "khách", test: "test" }[bo]} ${i + 1}/${ds.length}) `;
    try {
      const gui = bo === "so"
        ? await guiThuDH(env, SO_PHONG, may, { ...(await dienMoiNhan(env, thuSoDu(ds[i]), may, false, true)), tieuDe: dau + ds[i].tieuDe }, tenMay)
        : await guiThuBT(env, may, ds[i], bo === "mua" ? tenMay : "", dau);
      if (gui) ok++;
    } catch (e) { console.log("Lỗi gửi thử", bo, i + 1, String(e)); }
  }
  return ok;
}
// Khi May nhờ gửi thử: đổi mã này rồi đẩy lên. Đầu giờ kế tiếp, web gửi thư Z của khóa và thư đầu của mỗi bộ (4 thư) vào Gmail của May, đúng một lần cho mỗi mã
const GUI_THU_LAN = "2026-12-23-a";
async function guiThuMotLan(env) {
  const khoa = `gui-thu:${GUI_THU_LAN}`;
  if (!GUI_THU_LAN || !env.EMAIL_MAY || (await env.DB.get(khoa))) return;
  await env.DB.put(khoa, String(Date.now()), { expirationTtl: 3650 * NGAY });
  const may = env.EMAIL_MAY.toLowerCase();
  console.log("Gửi thử thư Z", await guiThuDH(env, TD_PHONG, may, { ...thuDH.thuZ, tieuDe: `(Gửi thử khóa) ${thuDH.thuZ.tieuDe}` }, await tenGuiThu(env)));
  for (const bo of ["so", "mua", "test"]) {
    await new Promise((r) => setTimeout(r, 700));
    console.log("Gửi thử bộ", bo, await guiThuBo(env, bo, 1));
  }
}

// Mỗi giờ chạy một lần. Thư tuần của khóa và của sổ dùng chung giới hạn 40 thư mỗi lần
async function chayThuTuDong(env, bayGio = Date.now()) {
  let daGui = 0;
  try { daGui = await chayThuDongHanh(env, bayGio); } catch (e) { console.log("Lỗi thư đồng hành", String(e)); }
  try { await chayThuSo(env, bayGio, 40 - daGui); } catch (e) { console.log("Lỗi thư sổ", String(e)); }
  try { await chayThuBaTuan(env, bayGio); } catch (e) { console.log("Lỗi thư 3 tuần", String(e)); }
  try { await guiThuMotLan(env); } catch (e) { console.log("Lỗi gửi thử", String(e)); }
}

// ---------- Thư báo cáo mỗi thứ Hai (Cloudflare tự chạy theo lịch trong wrangler.jsonc) ----------
async function lietKe(env, prefix) {
  const out = [];
  let cursor;
  do {
    const l = await env.DB.list({ prefix, cursor });
    for (const x of l.keys) out.push(await env.DB.get(x.name, "json"));
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return out.filter(Boolean);
}

async function soLieuTuan(env, bayGio = Date.now()) {
  const tu = bayGio - 7 * NGAY * 1000;
  const dk = await lietKe(env, "dk:");
  const dkMoi = dk.filter((e) => e.luc >= tu);
  const lh = (await dsLienHe(env, 100000)).filter((x) => x.luc >= tu);
  const dem = await soLieuKt(env);
  const truoc = await env.DB.get("bc:dem", "json");
  const don = await lietKe(env, "don:");
  const daTra = don.filter((d) => d.trangThai === "da-nhan" && (d.nhanLuc || 0) >= tu);
  const choTra = don.filter((d) => d.trangThai === "cho" && d.luc >= tu);
  const bai = (kiemTra.bai || []).map((b) => {
    const tuan = (k) => (truoc ? (dem[`${b.ma}:${k}`] || 0) - (truoc[`${b.ma}:${k}`] || 0) : null);
    const ketQua = {};
    lh.filter((x) => x.bai === b.ma).forEach((x) => { ketQua[x.kq] = (ketQua[x.kq] || 0) + 1; });
    const nhieuNhat = Object.entries(ketQua).sort((a, c) => c[1] - a[1])[0];
    return {
      ten: b.ten, batDau: tuan("_bat-dau"), xong: tuan("_xong"), email: lh.filter((x) => x.bai === b.ma).length,
      tongXong: dem[`${b.ma}:_xong`] || 0, nhieuNhat: nhieuNhat ? `${tenKq(b.ma, nhieuNhat[0])} (${nhieuNhat[1]})` : "",
    };
  });
  // yeswithmay: đơn đặt trước, đếm theo từng mẫu quảng cáo (utm_content)
  const datTruoc = banHang.sanPham.filter((sp) => sp.datTruoc).map((sp) => {
    const cua = don.filter((d) => d.sp === sp.ma);
    const tra = cua.filter((d) => d.trangThai === "da-nhan");
    const mau = {};
    for (const d of cua) {
      const k = tenNguon(d) || "(không qua link quảng cáo)";
      const m = (mau[k] ||= { tuan: 0, tong: 0, cho: 0 });
      if (d.trangThai === "da-nhan") { m.tong++; if ((d.nhanLuc || 0) >= tu) m.tuan++; }
      else if (d.luc >= tu) m.cho++;
    }
    return { ten: sp.ten, canDu: sp.datTruoc.canDu, ngayChot: sp.datTruoc.ngayChot, tong: tra.length, tuan: tra.filter((d) => (d.nhanLuc || 0) >= tu).length, mau: Object.entries(mau).sort((a, b) => b[1].tong - a[1].tong || b[1].cho - a[1].cho) };
  });
  return {
    tu, bayGio, coTuanTruoc: !!truoc, dem, datTruoc,
    emailMoi: dkMoi.length, tongEmail: dk.length,
    emailQua: dkMoi.filter((e) => e.loai?.includes("qua")).length,
    emailTest: dkMoi.filter((e) => e.loai?.includes("kiem-tra")).length,
    emailSales: dkMoi.filter((e) => e.loai?.includes("sales")).length,
    bai, daTra, choTra, doanhThu: daTra.reduce((t, d) => t + (d.gia || 0), 0),
  };
}

function thuBaoCao(s) {
  const ngay = (t) => new Date(t + 7 * 3600 * 1000).toISOString().slice(0, 10).split("-").reverse().join("/");
  const o = (x) => `<td style="padding:6px 10px;border-bottom:1px solid #E5D9C8">${x}</td>`;
  const so = (n) => (n === null ? "—" : n);
  const hangBai = s.bai.map((b) => `<tr>${o(esc(b.ten))}${o(so(b.batDau))}${o(so(b.xong))}${o(b.email)}${o(esc(b.nhieuNhat) || "—")}</tr>`).join("");
  const dsDon = s.daTra.map((d) => `<li>${esc(d.ten)} · ${tien(d.gia)} · ${esc(d.email)}</li>`).join("");
  return `<div style="font-family:Georgia,serif;color:#362A24;max-width:620px;line-height:1.6">
<h2 style="color:#6E2A34;margin:0 0 4px">Tuần qua ở mayphung.com và yeswithmay.com</h2>
<p style="margin:0 0 20px;color:#7A6C64">Từ ${ngay(s.tu)} đến ${ngay(s.bayGio)}</p>
<h3 style="color:#6E2A34;margin:20px 0 6px">Email</h3>
<p style="margin:0"><strong>${s.emailMoi}</strong> email mới (${s.emailQua} nhận sổ tay, ${s.emailTest} từ bài test, ${s.emailSales} người làm sales ở yeswithmay). Tổng danh sách: ${s.tongEmail}.</p>
<h3 style="color:#6E2A34;margin:20px 0 6px">Bài test</h3>
<table style="border-collapse:collapse;font-size:15px"><tr>${o("<b>Bài</b>")}${o("<b>Bắt đầu</b>")}${o("<b>Làm xong</b>")}${o("<b>Để lại email</b>")}${o("<b>Kết quả nhiều nhất</b>")}</tr>${hangBai}</table>
${s.coTuanTruoc ? "" : `<p style="color:#7A6C64;font-size:14px">Đây là thư đầu tiên nên cột "Bắt đầu" và "Làm xong" chưa có số của riêng tuần này. Từ thư sau sẽ có.</p>`}
<h3 style="color:#6E2A34;margin:20px 0 6px">Đơn hàng</h3>
<p style="margin:0"><strong>${s.daTra.length}</strong> đơn đã thanh toán · ${tien(s.doanhThu)}${s.choTra.length ? ` · ${s.choTra.length} đơn tạo trong tuần còn chờ chuyển khoản` : ""}</p>
${dsDon ? `<ul>${dsDon}</ul>` : ""}
${s.datTruoc.map((x) => `<h3 style="color:#6E2A34;margin:24px 0 6px">Đặt trước · ${esc(x.ten)}</h3>
<p style="margin:0 0 8px"><strong>${x.tong}${x.canDu ? `/${x.canDu}` : ""}</strong> người đã đặt và trả tiền (tuần này thêm ${x.tuan})${x.ngayChot ? `. Ngày chốt: ${esc(x.ngayChot)}` : ""}.</p>
${x.mau.length ? `<table style="border-collapse:collapse;font-size:15px"><tr>${o("<b>Mẫu quảng cáo</b>")}${o("<b>Đã trả, tuần này</b>")}${o("<b>Đã trả, tổng</b>")}${o("<b>Tạo đơn chưa trả (tuần này)</b>")}</tr>${x.mau.map(([k, m]) => `<tr>${o(esc(k))}${o(m.tuan)}${o(m.tong)}${o(m.cho)}</tr>`).join("")}</table>
<p style="color:#7A6C64;font-size:14px">Số người bấm vào từng mẫu xem trong trình quản lý quảng cáo của Meta. Web không đếm lượt xem để đỡ tốn lượt ghi.</p>` : `<p style="color:#7A6C64">Chưa có đơn nào.</p>`}`).join("")}
<p style="margin:26px 0 0"><a href="${SITE}/quan-ly/" style="color:#6E2A34">Mở trang quản lý</a> để xem chi tiết và tải file CSV.</p>
</div>`;
}

async function guiBaoCaoTuan(env, guiThu = false) {
  if (!env.EMAIL_MAY) return false;
  const s = await soLieuTuan(env);
  const ok = await guiEmail(env, {
    to: env.EMAIL_MAY,
    subject: `${guiThu ? "[Gửi thử] " : ""}Tuần qua: ${s.emailMoi} email mới · ${s.daTra.length} đơn${s.datTruoc.map((x) => ` · ${x.ten.split(" ").slice(0, 3).join(" ")} ${x.tong}${x.canDu ? "/" + x.canDu : ""}`).join("")}`,
    html: thuBaoCao(s),
  });
  // Chỉ lưu mốc khi thư đi được, để tuần sau so cho đúng
  if (ok && !guiThu) await env.DB.put("bc:dem", JSON.stringify(s.dem));
  return ok;
}

// ---------- yeswithmay.com: lấy trang trong _site/yes/ ----------
async function trangYes(request, env, url) {
  if (url.pathname.startsWith("/assets/")) return env.ASSETS.fetch(request);
  const dich = new URL("/yes" + url.pathname + url.search, url.origin);
  const res = await env.ASSETS.fetch(new Request(dich, request));
  // Cloudflare tự thêm/bỏ dấu / cuối đường dẫn: sửa địa chỉ chuyển hướng cho khỏi lộ /yes/
  const loc = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && loc) {
    const l = new URL(loc, dich);
    if (l.pathname === "/yes" || l.pathname.startsWith("/yes/")) {
      const h = new Headers(res.headers);
      h.set("location", (l.pathname.slice(4) || "/") + l.search);
      return new Response(null, { status: res.status, headers: h });
    }
  }
  return res;
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === "0 1 * * 1") ctx.waitUntil(guiBaoCaoTuan(env));
    else ctx.waitUntil(chayThuTuDong(env));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (url.hostname === "www.yeswithmay.com") return Response.redirect(SITE_YES + p + url.search, 301);
    const yes = laHostYes(url.hostname);
    // Trang quản lý chỉ ở mayphung.com (cookie đăng nhập gắn với một tên miền)
    if (yes && (p === "/quan-ly" || p.startsWith("/quan-ly/"))) return Response.redirect(SITE + p, 302);
    try {
      if (p === "/api/dang-ky" && request.method === "POST") return await dangKy(request, env, ctx);
      if (p === "/api/don" && request.method === "POST") return await taoDon(request, env);
      if (p.startsWith("/api/don/") && request.method === "GET") return await xemDon(p.slice(9).toUpperCase(), env);
      if (p === "/api/nhan-thu") return await nhanThu(request, env, url);
      if (p === "/api/huy-thu") return await huyThu(request, env, url);
      if (p === "/api/sepay" && request.method === "POST") return await sepay(request, env, ctx);
      if (p.startsWith("/hoc/")) return await phongHoc(request, env, url);
      if (p === "/quan-ly/email.csv") {
        if (!(await laMayDangNhap(request, env))) return new Response("Không có quyền.", { status: 403 });
        const ds = await env.DB.list({ prefix: "dk:" });
        // File này để nhập vào Kit, nên bỏ người đã hủy nhận thư
        const { huy } = await dsChan(env);
        const rows = (await Promise.all(ds.keys.map((x) => env.DB.get(x.name, "json")))).filter((e) => e && !huy.has(e.email.toLowerCase()));
        const csv = "email,ngay_dang_ky,o_dang_ky\n" + rows.map((e) => `${e.email},${new Date(e.luc).toISOString().slice(0, 10)},${e.loai.join(" ")}`).join("\n");
        return new Response("\ufeff" + csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="email-mayphung.csv"', "cache-control": "no-store" } });
      }
      if (p === "/api/kiem-tra" && request.method === "POST") return await kiemTraGhi(request, env);
      if (p === "/api/kiem-tra/lien-he" && request.method === "POST") return await kiemTraLienHe(request, env, ctx);
      if (p === "/quan-ly/kiem-tra.csv") {
        if (!(await laMayDangNhap(request, env))) return new Response("Không có quyền.", { status: 403 });
        const ds = await dsLienHe(env, 10000);
        const csv = "ngay,bai,ket_qua,gan_thu_hai,email,zalo\n" + ds.map((x) => [new Date(x.luc).toISOString().slice(0, 10), tenBai(x.bai), tenKq(x.bai, x.kq), x.phu ? tenKq(x.bai, x.phu) : "", x.email, x.zalo].map(csvO).join(",")).join("\n");
        return new Response("\ufeff" + csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="kiem-tra-mayphung.csv"', "cache-control": "no-store" } });
      }
      if (p === "/quan-ly/video") {
        if (!(await laMayDangNhap(request, env))) return Response.redirect(`${url.origin}/quan-ly/`, 303);
        if (request.method === "POST") {
          const [ok, loi] = await khoaTatCaVideo(env);
          return Response.redirect(`${url.origin}/quan-ly/video?khoa=${ok}&loi=${loi}`, 303);
        }
        return await kiemTraVideo(env, url);
      }
      if (p === "/quan-ly/" || p === "/quan-ly") return await quanLy(request, env, url);
      if (p.startsWith("/api/")) return json({ ok: false }, 404);
    } catch (e) {
      console.log("Lỗi", p, e.stack || e.message);
      return json({ ok: false, loi: "Có trục trặc nhỏ. Bạn thử lại giúp May nhé." }, 500);
    }
    if (yes) return trangYes(request, env, url);
    if (p === "/yes" || p.startsWith("/yes/")) return Response.redirect(SITE_YES + (p.slice(4) || "/") + url.search, 301);
    return env.ASSETS.fetch(request);
  },
};
