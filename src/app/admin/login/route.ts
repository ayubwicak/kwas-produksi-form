export function GET() {
  return new Response(`<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Masuk Admin KWaS</title>
  <link rel="stylesheet" href="/admin/login.css">
</head>
<body>
  <main class="shell">
    <section class="story" aria-label="KWaS Command">
      <div class="brand"><img class="brand-mark" src="/logo-kwas-putih.png" alt="KWaS"><span>COMMAND</span></div>
      <div class="story-content">
        <h2>Operasional lebih tertata.</h2>
        <p class="story-copy">Pantau inventori, vendor, dan laporan produksi dari satu dashboard.</p>
        <div class="flow" aria-label="Inventori, vendor, laporan">
          <span>Inventori</span><i aria-hidden="true"></i><span>Vendor</span><i aria-hidden="true"></i><span>Laporan</span>
        </div>
      </div>
      <div class="story-footer">CV Karya Wahana Sentosa</div>
    </section>
    <section class="content">
      <form class="login" method="post" action="/api/admin/login">
        <h1>Masuk sebagai admin</h1>
        <p class="intro">Masukkan sandi admin untuk mengakses dashboard.</p>
        <label for="pin">Sandi admin</label>
        <input id="pin" name="pin" type="password" autocomplete="current-password" placeholder="Masukkan sandi admin" required>
        <button type="submit">Masuk ke dashboard <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
        <p class="error" id="loginError" role="alert" hidden>Sandi salah atau layanan tidak tersedia. Periksa sandi dan coba lagi.</p>
        <p class="login-footer">Bukan admin? <a href="/">Buka form produksi</a></p>
      </form>
    </section>
  </main>
  <script src="/admin/login.js"></script>
</body>
</html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
