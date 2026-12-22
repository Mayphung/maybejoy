import markdownIt from "markdown-it";

const md = markdownIt({ html: true, breaks: true });

import { kiemTraNguon, kiemTraKetQua, baoLoi } from "./scripts/kiem-tra.mjs";

export default function (eleventyConfig) {
  // Cổng chặn: thấy lỗi thì dừng dựng web, bản đang chạy vẫn giữ nguyên (xem scripts/kiem-tra.mjs)
  eleventyConfig.on("eleventy.before", () => baoLoi(kiemTraNguon(), "dữ liệu"));
  eleventyConfig.on("eleventy.after", ({ dir }) => baoLoi(kiemTraKetQua(dir.output), "trang đã dựng"));
  eleventyConfig.addPassthroughCopy({ "src/assets": "assets" });
  // Sổ tay thực hành của khóa học: nằm trong phòng học nên chỉ mở được khi có chìa khóa
  eleventyConfig.addPassthroughCopy({ "src/tai-lieu/so-tay-thuc-hanh-om-ap-cam-xuc.pdf": "hoc/emotion-course/so-tay-thuc-hanh.pdf" });
  // Sổ viết 5 tuần Căn nhà bên trong: cũng nằm trong phòng học, mở bằng chìa khóa
  eleventyConfig.addPassthroughCopy({ "src/tai-lieu/can-nha-ben-trong.pdf": "hoc/soi-chieu/can-nha-ben-trong.pdf" });
  eleventyConfig.addPassthroughCopy({ "src/_redirects": "_redirects" });
  eleventyConfig.addPassthroughCopy({ "src/_headers": "_headers" });

  // Xuống dòng trong bài viết giữ nguyên như khi gõ
  eleventyConfig.amendLibrary("md", (lib) => lib.set({ breaks: true, typographer: false }));

  // Chữ có *nghiêng*, **đậm** trong các ô chữ ngắn
  eleventyConfig.addFilter("mdInline", (s) => md.renderInline(s || ""));
  eleventyConfig.addFilter("md", (s) => md.render(s || ""));
  // Dữ liệu đưa vào thẻ <script type="application/json"> an toàn
  eleventyConfig.addFilter("jsonScript", (v) => JSON.stringify(v ?? null).replace(/</g, "\\u003c"));
  // Bài kiểm tra đang bật
  // Phòng học: gắn mô tả ngắn và tên chặng (lấy từ trang bán khoangDung.json) vào từng tập.
  // Danh sách tập vẫn lấy từ khoaHoc.json; thiếu mô tả thì tập vẫn hiện, chỉ không có dòng mô tả.
  eleventyConfig.addFilter("phongHocBai", (bai, chang) => {
    const tra = {};
    (chang || []).forEach((c) => (c.bai || []).forEach((x, i) => {
      const so = parseInt(String(x.so || "").replace(/\D/g, ""), 10);
      if (!Number.isNaN(so)) tra[so] = { moTa: x.moTa || "", chang: i === 0 ? c : null };
    }));
    return (bai || []).map((b) => ({ ...b, moTa: tra[b.so]?.moTa || "", chang: tra[b.so]?.chang || null }));
  });
  eleventyConfig.addFilter("ktHien", (ds) => (ds || []).filter((b) => b.hien !== false));
  eleventyConfig.addFilter("ktGon", (ds) => (ds || []).map((b) => ({ ma: b.ma, ten: b.ten, moc: b.moc })));

  // Ngày kiểu Việt
  eleventyConfig.addFilter("dateVi", (d) => {
    const dt = new Date(d);
    return `${dt.getDate()} tháng ${dt.getMonth() + 1}, ${dt.getFullYear()}`;
  });
  eleventyConfig.addFilter("dateDots", (d) => {
    const dt = new Date(d);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(dt.getDate())}.${p(dt.getMonth() + 1)}.${dt.getFullYear()}`;
  });
  eleventyConfig.addFilter("isoDate", (d) => new Date(d).toISOString().slice(0, 10));

  // Số phút đọc (khoảng 200 chữ mỗi phút)
  eleventyConfig.addFilter("readMin", (content) => {
    const words = String(content || "").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 200));
  });

  // Bài viết dài (bỏ bài nháp), mới nhất lên đầu
  eleventyConfig.addCollection("posts", (api) =>
    api.getFilteredByGlob("src/bai-viet/*.md").filter((p) => !p.data.draft).sort((a, b) => b.date - a.date)
  );
  // Ba "cửa" Yêu · Sợ · Nhích, mỗi cửa một trang (/yeu/, /so/, /nhich/); bài vào cửa theo ô Chuyên mục
  eleventyConfig.addCollection("trangCua", (api) => {
    const d = (api.getAll()[0] || {}).data || {};
    return ((d.chuDe || {}).cua || []).filter((c) => String(c.url || "").startsWith("/"));
  });
  // Trang nhật ký ngắn: ghi chú, ảnh, câu tâm đắc
  eleventyConfig.addCollection("nhatKy", (api) =>
    api.getFilteredByGlob("src/nhat-ky/*.md").filter((p) => !p.data.draft).sort((a, b) => b.date - a.date)
  );

  // Trang mới nhất cho trang chủ: bài dài + trang nhật ký ngắn, mới nhất lên đầu
  eleventyConfig.addCollection("moiNhat", (api) =>
    [...api.getFilteredByGlob("src/bai-viet/*.md"), ...api.getFilteredByGlob("src/nhat-ky/*.md")]
      .filter((p) => !p.data.draft)
      .sort((a, b) => b.date - a.date)
  );

  eleventyConfig.addFilter("byCategory", (posts, cat) => (posts || []).filter((p) => p.data.category === cat));
  eleventyConfig.addFilter("byTag", (posts, tag) => (posts || []).filter((p) => (p.data.the || []).includes(tag)));
  eleventyConfig.addFilter("limit", (arr, n) => (arr || []).slice(0, n));
  eleventyConfig.addFilter("without", (arr, url) => (arr || []).filter((p) => p.url !== url));
  eleventyConfig.addFilter("byDate", (arr) => [...(arr || [])].sort((a, b) => b.date - a.date));
  eleventyConfig.addFilter("concat", (a, b) => [...(a || []), ...(b || [])]);
  // Đan bài dài vào giữa tường nhật ký: bài đầu tiên đứng đầu, rồi cứ "every" trang ngắn lại chen một bài
  eleventyConfig.addFilter("weave", (notes, posts, every = 6) => {
    const out = [];
    const ps = [...(posts || [])];
    (notes || []).forEach((n, i) => {
      if (i % every === 2 && ps.length) out.push(ps.shift());
      out.push(n);
    });
    return out.concat(ps);
  });
  eleventyConfig.addFilter("findBy", (arr, key, val) => (arr || []).find((x) => String(x[key]) === String(val)));
  eleventyConfig.addFilter("featured", (posts) => (posts || []).find((p) => p.data.noiBat) || (posts || [])[0]);
  eleventyConfig.addFilter("toMap", (list, k, v) => Object.fromEntries((list || []).map((x) => [x[k], x[v]])));
  eleventyConfig.addFilter("vnd", (n) => Number(n || 0).toLocaleString("vi-VN") + "đ");
  // Điền {gia}, {giaSau}, {ngayChot}, {ngayGiao}, {canDu} của một món trong banHang.json vào câu chữ
  eleventyConfig.addFilter("dienSp", (s, sp) => {
    const tien = (n) => Number(n || 0).toLocaleString("vi-VN") + "đ";
    const v = { ten: sp?.ten, gia: sp?.gia && tien(sp.gia), giaSau: sp?.giaSau && tien(sp.giaSau), ...(sp?.datTruoc || {}) };
    return String(s || "").replace(/\{(\w+)\}/g, (m, k) => (v[k] != null && v[k] !== "" ? String(v[k]) : m));
  });
  eleventyConfig.addFilter("digits", (s) => String(s || "").replace(/\D/g, ""));
  eleventyConfig.addFilter("navItem", (nav, key) => (nav || []).find((c) => c.key === key));

  return {
    dir: { input: "src", output: "_site", includes: "_includes", data: "_data" },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
  };
}
