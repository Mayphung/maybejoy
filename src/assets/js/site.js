/* maybejoy — một chút JavaScript, không thư viện nào */
(function () {
  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };

  /* ---------- Nguồn của lượt ghé (mã utm trên link quảng cáo) ----------
     Chỉ giữ 4 mã utm, trong 7 ngày, trên máy người xem; gắn vào đơn nếu họ mua (xem Chính sách bảo mật, mục 7). */
  var NGUON = 'mj-nguon';
  try {
    var qs = new URLSearchParams(location.search), ng = {}, co = false;
    [['utm_source', 's'], ['utm_medium', 'm'], ['utm_campaign', 'c'], ['utm_content', 'n']].forEach(function (k) {
      var v = (qs.get(k[0]) || '').slice(0, 60);
      if (/^[\w.\-]+$/.test(v)) { ng[k[1]] = v; co = true; }
    });
    if (co) { ng.luc = Date.now(); localStorage.setItem(NGUON, JSON.stringify(ng)); }
  } catch (e) {}
  var nguon = function () {
    var ng = store.get(NGUON);
    if (!ng || !ng.luc || Date.now() - ng.luc > 7 * 86400000) return null;
    return { s: ng.s, m: ng.m, c: ng.c, n: ng.n };
  };

  /* ---------- Chìa khóa phòng học đã có trên máy này ----------
     Chỉ để chỉ đường: web nhớ người này đã vào phòng nào, để hiện nút "Vào phòng học".
     Cửa phòng vẫn do máy chủ khóa (cookie riêng hoặc đường dẫn trong email), ai không có chìa vẫn bị chặn. */
  var PHONG = 'mj-phong';
  var dsPhong = function () { var d = store.get(PHONG); return d && typeof d === 'object' ? d : {}; };
  var ghiPhong = function (ma, url, deLai) {
    if (!/^[\w-]+$/.test(ma || '') || !url) return;
    var d = dsPhong();
    if (deLai && d[ma] && d[ma].url) return;
    d[ma] = { url: url, luc: Date.now() };
    store.set(PHONG, d);
  };
  var phongMoi = function () {
    var d = dsPhong(), tot = null;
    Object.keys(d).forEach(function (k) { if (d[k] && d[k].url && (!tot || d[k].luc > tot.luc)) tot = { ma: k, url: d[k].url, luc: d[k].luc }; });
    return tot;
  };
  // Ở trong phòng (máy chủ đã mở cửa cho học viên, không phải May xem trước): nhớ lại
  var phongNay = document.querySelector('main.hoc[data-phong]');
  var chuPhong = document.querySelector('[data-chu-phong][data-hoc-vien="1"]');
  if (phongNay && chuPhong) ghiPhong(phongNay.dataset.phong, location.pathname, true);
  var hienPhong = function () {
    var cua = phongMoi();
    if (!cua || phongNay) return;
    document.querySelectorAll('[data-vao-phong]').forEach(function (a) { a.href = cua.url; a.hidden = false; });
    if (document.querySelector('.nav-phong')) document.querySelectorAll('[data-nut-test]').forEach(function (a) { a.hidden = true; });
    var d = dsPhong();
    document.querySelectorAll('[data-da-co-phong]').forEach(function (box) {
      var x = d[box.dataset.daCoPhong];
      if (!x || !x.url) return;
      box.hidden = false;
      box.querySelectorAll('[data-vao-phong-link]').forEach(function (a) { a.href = x.url; });
      document.querySelectorAll('[data-an-khi-co-phong="' + box.dataset.daCoPhong + '"]').forEach(function (el) { el.hidden = true; });
    });
    document.querySelectorAll('[data-doi-vao-phong]').forEach(function (a) {
      var x = d[a.dataset.doiVaoPhong];
      if (x && x.url) { a.href = x.url; a.textContent = a.dataset.chuPhongNut; }
    });
  };
  hienPhong();

  /* ---------- Nút menu trên điện thoại ---------- */
  document.querySelectorAll('.nav-mo').forEach(function (b) {
    var m = document.getElementById(b.getAttribute('aria-controls'));
    if (!m) return;
    var dat = function (mo) {
      m.classList.toggle('mo', mo);
      b.setAttribute('aria-expanded', mo ? 'true' : 'false');
      b.setAttribute('aria-label', mo ? b.dataset.dong : b.dataset.mo);
    };
    b.addEventListener('click', function () { dat(!m.classList.contains('mo')); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') dat(false); });
    document.addEventListener('click', function (e) { if (!b.contains(e.target) && !m.contains(e.target)) dat(false); });
  });

  /* ---------- Hiện dần khi cuộn tới (trang chủ, trang cửa) ---------- */
  var lenDs = document.querySelectorAll('.len');
  if (lenDs.length && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('co-js');
    var nhin = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('thay'); nhin.unobserve(e.target); } });
    }, { threshold: 0.12 });
    lenDs.forEach(function (el) { nhin.observe(el); });
  }

  /* ---------- Form nhận email ---------- */
  // Ô sổ tay (loai = qua): gửi xong hay lỗi đều hiện cửa sổ #qua-hop (chữ ở site.chu.qua…)
  var hop = document.getElementById('qua-hop');
  var moHop = function (loi, email) {
    if (!hop || typeof hop.showModal !== 'function') return false;
    hop.querySelector('.qua-xong').hidden = !!loi;
    hop.querySelector('.qua-loi').hidden = !loi;
    hop.setAttribute('aria-labelledby', loi ? 'qua-hop-loi' : 'qua-hop-td');
    var em = hop.querySelector('[data-email]');
    if (em) em.textContent = email || '';
    var l = hop.querySelector('[data-loi]');
    l.textContent = loi && loi !== true ? loi : '';
    l.hidden = !l.textContent;
    if (!hop.open) hop.showModal();
    hop.scrollTop = 0;
    return true;
  };
  if (hop) hop.addEventListener('click', function (e) { if (e.target === hop) hop.close(); });
  var hetGio = function (p, ms) { return Promise.race([p, new Promise(function (ok) { setTimeout(ok, ms); })]); };
  document.querySelectorAll('form.mform').forEach(function (f) {
    // Ô báo nằm sau form, có khi cách một dòng "đồng ý nhận thư" (.mform-cs)
    var msg = f.nextElementSibling;
    if (msg && msg.classList.contains('mform-cs')) msg = msg.nextElementSibling;
    if (!msg || !msg.classList.contains('form-msg')) msg = null;
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = f.querySelector('button[type=submit]');
      var chuNut = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; if (hop && hop.dataset.dangGui) btn.textContent = hop.dataset.dangGui; }
      var data = Object.fromEntries(new FormData(f));
      var qua = data.loai === 'qua';
      // Kit chỉ là bản sao danh sách: chờ tối đa 4 giây, chậm hay lỗi cũng không giữ chân người đọc
      var kit = f.dataset.kit
        ? hetGio(fetch('https://app.kit.com/forms/' + f.dataset.kit + '/subscriptions', {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
            body: 'email_address=' + encodeURIComponent(data.email || '')
          }).catch(function () {}), 4000)
        : Promise.resolve();
      var ctl = 'AbortController' in window ? new AbortController() : null;
      var hen = setTimeout(function () { if (ctl) ctl.abort(); }, 15000);
      fetch('/api/dang-ky', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal: ctl ? ctl.signal : undefined })
        .then(function (r) { return r.json().catch(function () { return { ok: r.ok }; }); })
        .then(function (r) { return kit.then(function () { return r; }); })
        .then(function (r) {
          clearTimeout(hen);
          if (!r.ok) throw new Error(r.loi || 'loi');
          if (btn) btn.textContent = chuNut;
          f.hidden = true;
          if (msg) msg.textContent = qua
            ? (r.daGuiQua ? 'May gửi rồi đó! Bạn mở hộp thư nhé (xem cả mục Quảng cáo).' : 'May nhận được rồi! Sổ tay sẽ tới hộp thư của bạn sớm thôi.')
            : 'May nhận được rồi! Có gì mới May nhắn bạn.';
          if (qua) moHop(false, data.email);
        })
        .catch(function (err) {
          clearTimeout(hen);
          if (btn) { btn.disabled = false; btn.textContent = chuNut; }
          var loiMay = err && err.message && err.message !== 'loi' && !/fetch|network|abort|load/i.test(err.message) ? err.message : '';
          if (qua && moHop(loiMay || true, data.email)) { if (msg) msg.textContent = ''; return; }
          if (msg) msg.textContent = loiMay || 'Mạng hơi chập chờn. Bạn thử lại giúp May nhé.';
        });
    });
  });

  /* ---------- Phòng học: video tải khi mở tập, nhớ tập đã xem ---------- */
  var hoc = document.querySelector('.hoc-list');
  if (hoc) {
    var HK = 'mj-hoc-' + location.pathname;
    var seen = store.get(HK) || {};
    var bais = hoc.querySelectorAll('.hoc-bai');
    var tienDo = document.getElementById('hoc-tien-do');
    // Học viên thật (không phải May xem trước): báo máy chủ những tập đã đánh dấu, để biết khi nào xong cả khóa
    var chuPhong = document.querySelector('[data-chu-phong]');
    var baoTienDo = function () {
      if (!chuPhong || chuPhong.getAttribute('data-hoc-vien') !== '1' || location.pathname.indexOf('/hoc/emotion-course') !== 0) return;
      var ds = [];
      bais.forEach(function (b) { if (seen[b.dataset.so]) ds.push(b.dataset.so); });
      if (!ds.length) return;
      try { fetch('tien-do', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'ds=' + encodeURIComponent(ds.join(',')) }).catch(function () {}); } catch (e) {}
    };
    var capNhat = function () {
      var n = 0;
      bais.forEach(function (b) { var on = !!seen[b.dataset.so]; b.classList.toggle('da-xem', on); b.querySelector('.hoc-check input').checked = on; if (on) n++; });
      if (tienDo) tienDo.textContent = n ? 'đã xem ' + n + '/' + bais.length + ' tập' : '';
    };
    var nap = function (d) {
      var v = d.querySelector('.hoc-video');
      if (v && !v.firstChild) {
        var gan = function (src) {
          var f = document.createElement('iframe');
          f.src = src; f.allow = 'autoplay; fullscreen; picture-in-picture'; f.allowFullscreen = true; f.loading = 'lazy';
          f.title = 'Video bài học';
          v.appendChild(f);
        };
        if (v.dataset.stream) {
          // Video trên Stream: xin "vé xem" ngắn hạn từ máy chủ (chỉ cấp khi có chìa khóa hợp lệ)
          var so = d.closest('.hoc-bai').dataset.so;
          fetch('video?bai=' + encodeURIComponent(so), { credentials: 'same-origin' })
            .then(function (r) { return r.ok ? r.json() : Promise.reject(); })
            .then(function (j) { if (j && j.url && !v.firstChild) gan(j.url); else throw 0; })
            .catch(function () { v.innerHTML = '<p class="hoc-loi">Video chưa mở được. Bạn tải lại trang giúp mình, vẫn không được thì trả lời email của May nhé.</p>'; });
        } else if (v.dataset.src) gan(v.dataset.src);
      }
    };
    bais.forEach(function (b) {
      var d = b.querySelector('details');
      if (d.open) nap(d);
      d.addEventListener('toggle', function () { if (d.open) nap(d); });
      b.querySelector('.hoc-check input').addEventListener('change', function (e) {
        seen[b.dataset.so] = e.target.checked; store.set(HK, seen); capNhat(); baoTienDo();
      });
      var tiep = b.querySelector('.hoc-tiep');
      if (tiep) tiep.addEventListener('click', function () {
        var sau = b.nextElementSibling && b.nextElementSibling.querySelector('details');
        if (!sau) return;
        seen[b.dataset.so] = true; store.set(HK, seen); capNhat(); baoTienDo();
        d.open = false; sau.open = true;
        b.nextElementSibling.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    capNhat(); baoTienDo();
  }

  /* ---------- Cáu xong mới tiếc ---------- */
  var qs = document.querySelectorAll('.kd-q');
  if (qs.length) {
    var dem = document.getElementById('kd-dem');
    qs.forEach(function (q) {
      q.addEventListener('click', function () {
        q.setAttribute('aria-pressed', q.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
        var n = document.querySelectorAll('.kd-q[aria-pressed="true"]').length;
        if (dem) dem.textContent = n === 0 ? '' : n === 1 ? 'một dòng giống bạn. đọc tiếp nhé ↓' : n + ' dòng giống bạn. vậy thì đọc tiếp nhé ↓';
      });
    });
  }
  var steps = document.querySelectorAll('#kd-steps li');
  if (steps.length) {
    var lbl = document.getElementById('kd-breath-lbl');
    var rings = document.querySelectorAll('.kd-breath .ring');
    var cur = 0, auto = null, chay = false;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var show = function (i) {
      cur = i;
      steps.forEach(function (s, j) { s.classList.toggle('on', j === i); });
      if (!chay && lbl) lbl.textContent = steps[i].querySelector('.t').textContent.toLowerCase();
    };
    var startAuto = function () { if (!reduce) auto = setInterval(function () { show((cur + 1) % steps.length); }, 3600); };
    steps.forEach(function (s, i) {
      s.querySelector('button').addEventListener('click', function () { clearInterval(auto); show(i); });
    });
    startAuto();
    var tryBtn = document.getElementById('kd-try');
    if (tryBtn) tryBtn.addEventListener('click', function () {
      if (chay) return;
      chay = true; clearInterval(auto); show(1);
      var vong = document.querySelector('.kd-breath');
      if (vong && vong.getBoundingClientRect().top < 0) vong.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      var goc = tryBtn.textContent;
      tryBtn.classList.add('chay');
      rings.forEach(function (r) { r.style.animation = 'none'; void r.offsetWidth; r.style.animation = ''; });
      var t0 = Date.now();
      var tick = setInterval(function () {
        var s = (Date.now() - t0) / 1000;
        if (s >= 30) {
          clearInterval(tick); chay = false;
          lbl.textContent = 'xong rồi';
          tryBtn.classList.remove('chay');
          tryBtn.textContent = 'Bạn vừa có một khoảng dừng. Thử lại?';
          setTimeout(function () { show(4); }, 1200);
          return;
        }
        var p = s % 10;
        lbl.textContent = p < 4 ? 'hít vào…' : p < 5 ? 'giữ…' : 'thở ra…';
        tryBtn.textContent = 'Đang thở cùng May · còn ' + Math.ceil(30 - s) + ' giây';
      }, 200);
    });
  }
  var sticky = document.getElementById('kd-sticky');
  if (sticky) {
    var heroCta = document.querySelector('.kd-hero-cta');
    var giaBox = document.getElementById('gia');
    var dangDoi = false;
    var capNhatSticky = function () {
      dangDoi = false;
      var h = heroCta.getBoundingClientRect(), g = giaBox.getBoundingClientRect();
      var quaHero = h.bottom < 0;
      var thayGia = g.top < window.innerHeight && g.bottom > 0;
      sticky.hidden = !quaHero || thayGia;
    };
    window.addEventListener('scroll', function () { if (!dangDoi) { dangDoi = true; requestAnimationFrame(capNhatSticky); } }, { passive: true });
    capNhatSticky();
  }

  /* ---------- Thanh toán ---------- */
  var tt = document.getElementById('tt-form');
  if (tt) {
    var q = new URLSearchParams(location.search);
    var want = q.get('sp') || '';
    var opts = Array.prototype.slice.call(tt.querySelectorAll('.co-opt'));
    var exact = opts.filter(function (o) { return o.querySelector('input').value === want; })[0];
    var phong = exact ? exact.dataset.phong : (opts.some(function (o) { return o.dataset.phong === want; }) ? want : '');
    if (phong) {
      opts.forEach(function (o) { o.hidden = o.dataset.phong !== phong; });
      var first = exact || opts.filter(function (o) { return !o.hidden; })[0];
      first.querySelector('input').checked = true;
      var ten = first.querySelector('.t').textContent;
      var mt = document.getElementById('tt-meta'); mt.textContent = mt.textContent + ' · ' + ten;
      document.title = 'Thanh toán ' + ten + ' — May Phung';
    }
    var daCo = document.getElementById('tt-da-co');
    var phongChon = phong || ((opts.filter(function (o) { return o.querySelector('input').checked; })[0] || {}).dataset || {}).phong;
    var coSan = phongChon && dsPhong()[phongChon];
    if (daCo && coSan && coSan.url) {
      daCo.hidden = false;
      daCo.querySelector('[data-vao-phong-link]').href = coSan.url;
    }
    var visible = opts.filter(function (o) { return !o.hidden; });
    if (visible.length === 1) document.getElementById('tt-pick').classList.add('one');

    var KEY = 'mj-don';
    var showQr = function (d) {
      tt.hidden = true;
      document.getElementById('tt-qr').hidden = false;
      document.querySelectorAll('[data-ma]').forEach(function (x) { x.textContent = d.ma; });
      document.getElementById('tt-gia').textContent = d.giaChu;
      var img = document.getElementById('tt-qr-img');
      if (d.qr) img.src = d.qr; else img.hidden = true;
      poll(d.ma, 0);
    };
    var showDone = function (link, mk) {
      document.getElementById('tt-qr').hidden = true;
      tt.hidden = true;
      document.getElementById('tt-xong').hidden = false;
      var vao = document.getElementById('tt-vao');
      if (link) { vao.href = mk ? link + '&mk=' + encodeURIComponent(mk) : link; vao.hidden = false; } else vao.hidden = true;
      var mkEl = document.getElementById('tt-mk');
      if (mkEl) { if (mk) { document.getElementById('tt-mk-v').textContent = mk; mkEl.hidden = false; } else mkEl.hidden = true; }
      var mp = link && link.match(/\/hoc\/([\w-]+)\//);
      if (mp) { ghiPhong(mp[1], link); hienPhong(); }
      var dc = document.getElementById('tt-da-co'); if (dc) dc.hidden = true;
      try { sessionStorage.removeItem(KEY); } catch (e) {}
    };
    var poll = function (ma, n) {
      fetch('/api/don/' + ma, { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (r.ok && r.trangThai === 'da-nhan' && (r.link || r.datTruoc)) return showDone(r.link, r.matKhau);
          if (n < 450) setTimeout(function () { poll(ma, n + 1); }, 4000);
        })
        .catch(function () { if (n < 450) setTimeout(function () { poll(ma, n + 1); }, 8000); });
    };
    try {
      var saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (saved && saved.ma && Date.now() - saved.luc < 3 * 3600 * 1000) showQr(saved);
    } catch (e) {}

    tt.addEventListener('submit', function (e) {
      e.preventDefault();
      var m = document.getElementById('tt-msg');
      var email = document.getElementById('tt-email').value.trim();
      var sp = (tt.querySelector('input[name=sp]:checked') || {}).value;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { m.textContent = 'Email chưa đúng, bạn xem lại giúp May nhé.'; return; }
      var btn = tt.querySelector('button[type=submit]');
      btn.disabled = true; m.textContent = '';
      fetch('/api/don', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email, hoTen: (document.getElementById('tt-ten') || {}).value || '', nhanThu: !!(document.getElementById('tt-nhan') || {}).checked, sp: sp, nguon: nguon() }) })
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (!r.ok) throw new Error(r.loi || '');
          r.luc = Date.now();
          try { sessionStorage.setItem(KEY, JSON.stringify(r)); } catch (e) {}
          showQr(r);
        })
        .catch(function (err) {
          btn.disabled = false;
          m.textContent = (err && err.message) || 'Mạng hơi chập chờn. Bạn thử lại giúp May nhé.';
        });
    });
  }

  /* ---------- Trang chủ: Việc hôm nay ---------- */
  var tasks = document.querySelector('.p-home .tasks');
  if (tasks) {
    var d = new Date();
    var days = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'];
    var dateEl = document.getElementById('hom-nay');
    if (dateEl) dateEl.textContent = days[d.getDay()] + ', ngày ' + d.getDate() + ' tháng ' + (d.getMonth() + 1) + ' năm ' + d.getFullYear();
    var key = 'mj-vo-' + d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    var st = store.get(key) || {};
    var items = tasks.querySelectorAll('.item[data-i]:not(.mine)');
    var mine = tasks.querySelector('.item.mine');
    var total = items.length + (mine ? 1 : 0);
    var totEl = document.getElementById('done-total');
    if (totEl) totEl.textContent = total;

    function setDone(item, on) {
      item.classList.toggle('done', on);
      var b = item.querySelector('button.box');
      if (b) b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    function count() {
      var n = tasks.querySelectorAll('.item.done').length;
      var m = 'Một việc cũng là đi.';
      if (n === 0) m = 'Chưa gạch gì? Cũng được. Mai làm tiếp.';
      else if (n >= 3 && n < total - 1) m = 'Được mấy việc rồi. Nghỉ chút đi.';
      else if (n === total - 1) m = 'Còn một việc. Hay để mai cũng được.';
      else if (n >= total) m = 'Xong hết?! Hôm nay bạn giỏi thật.';
      var nEl = document.getElementById('done-n'), mEl = document.getElementById('done-msg');
      if (nEl) nEl.textContent = n;
      if (mEl) mEl.textContent = m;
    }
    function save() {
      var s = {};
      items.forEach(function (it) { s[it.dataset.i] = it.classList.contains('done'); });
      s.mine = st.mine || '';
      s.mineDone = mine ? mine.classList.contains('done') : false;
      st = s; store.set(key, s);
    }
    items.forEach(function (it) {
      var i = it.dataset.i;
      setDone(it, i in st ? !!st[i] : it.dataset.default === '1');
      it.querySelector('button.box').addEventListener('click', function () {
        setDone(it, !it.classList.contains('done')); save(); count();
      });
      it.querySelectorAll('[data-tick]').forEach(function (a) {
        a.addEventListener('click', function () { setDone(it, true); save(); count(); });
      });
    });

    if (mine) {
      var form = document.getElementById('mine-form');
      var input = document.getElementById('viec-cua-ban');
      var doneBox = mine.querySelector('.mine-done');
      var text = document.getElementById('mine-text');
      var showMine = function (on) {
        mine.classList.toggle('done', on);
        form.hidden = on; doneBox.hidden = !on;
        if (on) text.textContent = st.mine;
      };
      showMine(!!(st.mineDone && st.mine));
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var v = input.value.trim();
        if (!v) { input.focus(); return; }
        st.mine = v; showMine(true); save(); count();
      });
      document.getElementById('mine-undo').addEventListener('click', function () {
        st.mine = ''; input.value = ''; showMine(false); save(); count(); input.focus();
      });
    }
    count();
  }

  /* ---------- Yêu con, Quý mình: lọc theo thẻ, hiện 5 bài mỗi lần ---------- */
  var tagBtns = document.querySelectorAll('.door-f[data-the], .chip-all[data-the]');
  if (tagBtns.length) {
    var rows = Array.prototype.slice.call(document.querySelectorAll('.me-row'));
    var tline = document.getElementById('the-line');
    var more = document.getElementById('me-more');
    var stepEl = document.querySelector('[data-step]');
    var STEP = stepEl ? parseInt(stepEl.getAttribute('data-step'), 10) || 5 : 5, curKey = 'all', shown = STEP;
    var match = function (r) { return curKey === 'all' || (' ' + r.dataset.the + ' ').indexOf(' ' + curKey + ' ') > -1; };
    var render = function () {
      var n = 0, total = 0;
      rows.forEach(function (r) {
        var ok = match(r);
        if (ok) total++;
        var show = ok && n < shown;
        if (show) n++;
        r.hidden = !show;
      });
      if (more) more.hidden = n >= total;
      if (tline) tline.textContent = curKey === 'all' ? '' : 'có ' + total + ' bài';
    };
    var pick = function (key) {
      curKey = key; shown = STEP;
      tagBtns.forEach(function (b) { var on = b.dataset.the === key; b.setAttribute('aria-pressed', on); b.classList.toggle('on', on); });
      render();
    };
    tagBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        pick(b.getAttribute('aria-pressed') === 'true' && b.dataset.the !== 'all' ? 'all' : b.dataset.the);
      });
    });
    if (more) more.addEventListener('click', function () {
      var first = shown;
      shown += STEP; render();
      var nxt = rows.filter(function (r) { return !r.hidden; })[first];
      if (nxt) { var a = nxt; a.focus({ preventScroll: true }); }
    });
    render();
  }

  /* ---------- (cũ) lọc theo kiểu ngày ---------- */
  var chips = document.querySelectorAll('.chip[data-mood]');
  if (chips.length) {
    var cells = document.querySelectorAll('.mas .cell');
    chips.forEach(function (c) {
      c.addEventListener('click', function () {
        var m = c.dataset.mood;
        chips.forEach(function (x) { var on = x === c; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
        cells.forEach(function (cell) {
          var show = m === 'all' || cell.dataset.mood === m;
          cell.hidden = !show;
        });
      });
    });
  }

  /* ---------- Phiếu bài kiểm tra: đánh dấu đề đã làm ---------- */
  document.querySelectorAll('.kt-the[data-kt]').forEach(function (a) {
    var kq = store.get('mj-kt-' + a.dataset.kt);
    var ten = kq && kq.tenKq;
    if (!kq || !kq.kq || !kq.daGui) return;
    var dau = a.querySelector('.kt-dau'), nut = a.querySelector('.kt-nut');
    if (dau && ten) { dau.querySelector('b').textContent = ten; dau.hidden = false; a.classList.add('da-lam'); }
    if (nut) nut.textContent = nut.dataset.xem;
  });
})();
