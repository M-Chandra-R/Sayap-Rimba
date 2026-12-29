# Rimba — simulasi burung di hutan hujan

Game petualangan berbasis Three.js. Pemain terbang sebagai burung di hutan rimba, sendirian atau dalam battle royale online di jaringan lokal. Semua aset (terrain, pohon, batu, burung, item, senjata, jetpack, loot) dan teksturnya dibuat secara prosedural di Blender lalu diekspor ke GLB.

## Menjalankan

### Server multiplayer (Docker)

```bash
BUILDX_BAKE_ENTITLEMENTS_FS=0 docker compose up -d --build     # build client + jalankan server game dan nginx
docker compose logs -f           # lihat log (pemain masuk/keluar)
docker compose down              # hentikan
```

`BUILDX_BAKE_ENTITLEMENTS_FS=0` diperlukan di Docker versi baru, karena tanpa itu build berhenti dengan pesan `additional privileges requested`.

Ada dua container:

| Service | Port | Isi |
|---|---|---|
| `web` (nginx) | 5173, 5443 (HTTPS) | File hasil build. WebSocket `/ws` dan `/health` diteruskan ke `sayap-rimba`. Konfigurasi di [nginx/default.conf](nginx/default.conf). HTTPS memakai sertifikat self-signed yang dibuat sekali saat container pertama jalan ([nginx/selfsigned-cert.sh](nginx/selfsigned-cert.sh)) dan disimpan di volume `3d-game_certs`. HTTPS diperlukan untuk giro di HP. |
| `sayap-rimba` (Node) | 7777 | Server game. Port ini juga tetap melayani file game. |

Buka `http://<IP-PC-server>:5173` dari perangkat mana pun di jaringan yang sama (contoh: `http://192.168.30.204:5173`). Alamat lama `:7777` tetap bisa dipakai. Port 5173 bentrok dengan `npm run dev`, jadi hentikan Vite dulu sebelum `docker compose up`. Port 8080 tidak dipakai karena sudah terpakai ERPNext di mesin ini.

Leaderboard disimpan di volume Docker `3d-game_leaderboard`, jadi tetap ada setelah container di-restart. Untuk mereset: `docker compose down && docker volume rm 3d-game_leaderboard`.

Jika klien lain tidak bisa membuka halaman, izinkan portnya di Windows Firewall:

```powershell
New-NetFirewallRule -DisplayName "Sayap Rimba" -Direction Inbound -Protocol TCP -LocalPort 5173,5443,7777 -Action Allow
```

### Tanpa Docker

```bash
npm install
npm run dev        # http://localhost:5173 (mode solo; /ws diteruskan ke server di port 7777)
npm run dev:lan    # sama, bisa diakses perangkat lain di jaringan lokal (http://<IP-PC>:5173)
npm run server     # server multiplayer di port 7777 (memakai dist/, jadi build dulu)
npm start          # build + server sekaligus
```

`npm run build` menjalankan `vite build`, lalu [tools/optimize-assets.mjs](tools/optimize-assets.mjs) yang mengompres aset di `dist/` (file di `public/` tidak diubah):

- Model `.glb` dikompres dengan meshopt, dan normal serta vertex color dikuantisasi. Posisi tetap float karena dibaca di CPU.
- Tekstur diubah ke WebP.
- Versi lite di `assets/lite/` dan `textures/lite/` dipakai kualitas Rendah dan ponsel. Teksturnya maksimal 512 px (atlas daun 1024 px), dan terrain disederhanakan dari 205 ribu ke 95 ribu segitiga. Vertex di sekitar ketinggian air dikunci, jadi garis pantai tidak berubah.
- Klien memilih file lewat `assets/manifest.json`. Tanpa manifest (`npm run dev`), aset asli yang dipakai.

Total unduhan turun dari 21,5 MB menjadi 7,3 MB (Sedang/Tinggi) dan 5,0 MB (Rendah/ponsel), sebelum gzip dari nginx.

Variabel lingkungan server: `PORT` (default 7777), `STATIC_DIR` (default `dist/`), `DATA_DIR` (default `data/`, lokasi `leaderboard.json`).

Khusus pengujian: `EVENT_DELAY=5` membuat quick event muncul setiap 5 detik, dan `EVENT_KIND=tempest`, `EVENT_KIND=lootrain`, atau `EVENT_KIND=tsunami` memaksa satu jenis event (selama event itu aktif di server tersebut). Contoh: `EVENT_DELAY=4 EVENT_KIND=tempest npm run server`.

Parameter URL:

| Parameter | Fungsi |
|---|---|
| `?q=low` / `?q=medium` / `?q=high` | Kualitas grafis (bisa juga diatur di menu Opsi) |
| `?res=auto` / `?res=100` / `85` / `70` / `50` | Resolusi render (bisa juga diatur di menu Opsi dan menu Jeda) |
| `?auto=adventure` / `?auto=free` | Langsung mulai tanpa menu |
| `?auto=br&name=Nama&room=r1` | Langsung login dan masuk ke server `r1` |
| `?debug` | Mengekspos `window.__game` di build produksi |
| `?touch` | Memaksa kontrol layar sentuh (untuk mencoba di desktop) |

### Main di ponsel dan tablet

Perangkat layar sentuh terdeteksi otomatis (`pointer: coarse`). Kualitas grafis default menjadi Rendah (profil ponsel yang lebih ringan dari Rendah di desktop) dengan resolusi Otomatis, game masuk layar penuh dan terkunci mendatar saat dimulai (jika browser mengizinkan), dan saat posisi tegak muncul pesan untuk memutar perangkat. Kontrolnya:

| Kontrol | Fungsi |
|---|---|
| Separuh kiri layar | Joystick muncul di titik sentuhan dan menggerakkan burung relatif terhadap arah pandang: maju = kepak (di darat: jalan), mundur = rem, kiri/kanan = bergeser ke samping. Joystick tidak memutar kamera |
| Sisa layar kanan | Geser untuk memutar kamera dan arah terbang, sekaligus membidik. Lihat ke atas/bawah sambil maju untuk naik/turun |
| Tembak | Tombol terbesar. Tahan untuk menembak; geser sambil menahan untuk membidik |
| Naik, Nitro, Tukik | Tombol kecil melengkung di sekitar Tembak; sama dengan Spasi, Shift, Z. Di mode solo, Naik menempati posisi tombol besar |
| Bidik | Teropong Penusuk Langit (ketuk nyala/mati, hanya muncul saat memegang senjata itu) |
| Telur, Perisai, Cacing | Skill, dengan angka sisa di pojok tombol |
| Skill orb (2×2 di tepi kanan) | Invisible, Kabut Asap, Mata Elang, Berak. Warnanya sama dengan orb-nya; saat cooldown muncul sapuan gelap dan sisa detik |
| Nama senjata di HUD | Ketuk untuk ganti senjata |
| ◀ ▶ | Ganti pemain yang ditonton saat spectate |
| Baris atas | Jeda, Chat, Skor, Kamera, Peta, layar penuh; di mode solo juga Waktu dan Ulang. Jelajah Bebas punya tombol Lambat/Cepat |

Semua tombol memakai ikon (SVG di [src/icons.js](src/icons.js)); nama tombol tetap menjadi label aksesibilitas dan *tooltip*.

**Pengaturan kontrol** (menu Opsi, atau Jeda → Kontrol):

- **Sensitivitas**: kecepatan putar kamera untuk geser layar dan mouse. Ada juga pengali terpisah untuk saat membidik dengan teropong.
- **Giro** (Mati / Saat membidik / Selalu): arahkan kamera dengan memutar dan memiringkan HP. Pada sensitivitas 100%, putaran HP 1:1 dengan putaran kamera. Opsi Balik sumbu tidak memengaruhi giro. Browser hanya memberi data giroskop ke halaman HTTPS, jadi buka `https://<IP-PC-server>:5443`. Sertifikatnya self-signed, jadi peringatan "tidak aman" perlu dilewati sekali. Di iOS, izin sensor diminta saat giro dinyalakan.
- **Atur posisi & ukuran tombol** (hanya di menu Jeda): ketuk tombol untuk memilih, geser untuk memindahkan, lalu atur ukuran dan transparansinya dengan slider. Joystick juga bisa dipindah (posisi diamnya) dan diubah ukurannya. Reset mengembalikan tata letak bawaan. Posisi disimpan sebagai proporsi layar, jadi tetap pas setelah HP diputar atau dipakai di HP lain.

HUD ditata ulang untuk layar sentuh: peta mini dan kill feed di kanan atas, darah dan senjata di tengah bawah, dan chat di kiri atas. Semua tombol sentuh memakai jalur input yang sama dengan keyboard dan mouse, jadi aturan game tidak berubah.

## Mode

- **Petualangan**: kumpulkan 12 bulu emas yang tersebar di seluruh peta, lalu kembali ke sarang di dataran tinggi dekat air terjun. Stamina berkurang saat mengepak atau menukik dan terisi lagi saat meluncur. Setiap bulu emas menambah stamina.
- **Jelajah Bebas**: stamina tak terbatas, nitro tak terbatas, tanpa misi, dan kecepatan bisa diubah dengan `[` / `]`.
- **Battle Royale Online**: lihat bagian berikut.

## Battle Royale Online

Burung-burung berukuran besar memegang senjata yang lebih besar lagi dan terbang dengan jetpack. Pemain terakhir yang masih terbang menang.

**Alur**

1. Masukkan username (2–16 huruf).
2. Pilih server di daftar, atau buat server baru. Ada dua server permanen: *Hutan Utama* dan *Lembah Air Terjun*.
3. Selama menunggu, pemain bebas latihan terbang. Tembakan belum memberi damage.
4. Saat ada 2 pemain atau lebih, hitung mundur 15 detik berjalan otomatis. Host juga bisa menekan Enter untuk mulai dalam 4 detik.
5. Semua pemain diterjunkan di sekitar zona. Cari loot (tidak ada penanda cahaya, jadi perhatikan benda yang melayang dan berputar di tanah) dan skill orb (berpilar cahaya), lalu bertarung.
6. Badai ungu menyusut dalam 5 fase. Berada di luar zona mengurangi darah setiap detik.
7. Pemain yang tumbang melihat dialog berisi penyebab kematian dan peringkat. Tombol **Spectate** menutup dialog, lalu pemain menonton pemain lain yang masih hidup (A/D untuk ganti). Setelah ronde selesai, muncul hasil ronde dan papan peringkat global, lalu ronde baru dimulai.

Pemain yang masuk di tengah ronde menonton sampai ronde berikutnya. Ronde yang dimainkan sendirian tidak dihitung sebagai kemenangan di leaderboard.

**Senjata**

| Slot | Senjata | Karakter |
|---|---|---|
| 1 | Pelontar Biji | Senjata awal, tembakan cepat, akurat |
| 2 | Sapu Jagat | Shotgun 9 peluru, kuat di jarak dekat |
| 3 | Penusuk Langit | Sniper 78 damage, bisa dibidik dengan klik kanan |
| 4 | Gergaji Hujan | Minigun 22 tembakan/detik, perlu berputar dulu |

**Loot dan skill**

| Loot | Isi |
|---|---|
| Peti Amunisi (kuning) | +300 amunisi (mulai dengan 400, maksimal 1500) |
| Helm Baja (biru) | +50 armor; armor menyerap 70% damage |
| Jeriken Nitro (oranye) | +60 bahan bakar jetpack |
| Telur Bom | +2 telur. G: lempar, meledak saat kena tanah/burung (radius 10 m) |
| Perisai Gelembung | E: kebal 4,5 detik |
| Cacing Sehat | R: +55 darah (24 di peta per ronde) |
| Senjata (ungu) | Senjata baru + amunisinya |

Burung yang tumbang menjatuhkan amunisi dan satu item acak.

**Skill orb**

Berbeda dengan loot biasa, skill muncul sebagai orb bercahaya yang mudah dicari: bola berwarna dengan ikon skill, cincin berputar, dan pilar cahaya setinggi 90 m yang tetap terlihat dari jauh. Di peta mini, orb tampil sebagai berlian berwarna. Setiap ronde dimulai dengan 2 orb per skill, lalu orb baru muncul acak tiap 10–18 detik (di dalam zona aman, maksimal 14 orb sekaligus). Skill bisa ditumpuk sampai 9 dan diambil berulang kali. Setiap skill punya cooldown sendiri, yaitu 15 detik.

Di keyboard, **Tab** memilih skill berikutnya yang masih ada stoknya dan **Q** memakai skill yang dipilih, jadi tangan tidak perlu menjangkau angka. Skill yang dipilih terangkat di bar skill dengan label Q. Saat mengambil orb dan skill yang dipilih sedang kosong, pilihan otomatis pindah ke skill baru itu. Tombol 5–8 tetap bisa dipakai langsung.

| Tombol | Skill | Efek |
|---|---|---|
| 5 | Invisible (ungu) | Menghilang 5 detik. Di layar sendiri burung agak transparan dan berkedip pelan; di layar musuh nyaris tak terlihat, tanpa senjata, jetpack, dan label nama |
| 6 | Kabut Asap (putih) | Burung mengeluarkan asap putih tebal selama 6 detik dan asapnya bertahan sekitar 10 detik. Musuh yang terbang masuk ke asap melihat layar memutih, dan label nama burung di dalam asap disembunyikan |
| 7 | Mata Elang (kuning) | Selama 5 detik semua musuh terlihat menembus tanah dan pohon sebagai siluet kamera thermal, dengan penanda di atas kepala dan titik di peta mini. Mata Elang juga menembus Invisible |
| 8 | Berak (cokelat) | Lempar bom kotoran ke arah bidikan. Burung dalam radius 8 m dari titik jatuhnya mendapat cipratan di layar selama 10 detik. Perisai gelembung menahannya |

Efek yang sedang aktif tampil sebagai chip kecil di bawah info zona.

**Quick event**

Selama ronde, server memicu event acak dari daftar event yang aktif. Saat membuat server, pembuat memilih event mana yang boleh muncul lewat kotak centang (semua tercentang secara default; tanpa centang berarti tanpa quick event). Server permanen selalu memakai semua event. Daftar server menampilkan event yang aktif di tiap server. Event pertama muncul 25–40 detik setelah ronde dimulai, lalu ada jeda 28–50 detik antar-event. Setiap event diumumkan 6 detik sebelumnya di tengah layar, di chat, dan di label bawah info zona.

| Event | Durasi | Efek |
|---|---|---|
| Badai Hebat | 26 dtk | Langit gelap, hujan, dan kabut tebal. Angin 10–16 m/s menyeret burung dan arahnya berubah-ubah. Turbulensi mengguncang arah, dongakan, dan kemiringan burung, sehingga bidikan ikut goyah, ditambah hentakan angin acak. Efeknya lebih lemah dekat tanah (sekitar 35%) dan di dalam kanopi. Petir menyambar tiap 1–2 detik di dekat posisi yang dituju burung. Sebelumnya muncul kolom cahaya biru selama 1,5 detik, lalu petir memberi 25 damage dalam radius 9 m. Perisai gelembung menahan petir. |
| Hujan Loot | 8 dtk | 16 loot acak jatuh di satu titik di dalam zona aman. Titiknya ditandai cincin emas di peta mini sejak peringatan. |
| Tsunami | 36 dtk | Gelombang setinggi 34 m menyapu seluruh peta dari satu arah mata angin (diumumkan saat peringatan, dengan panah di peta mini). Burung yang berada di dalam gelombang dan kurang dari 34 m di atas tanah terkena 8 damage tiap 0,25 detik dan terdorong searah gelombang. Terbang tinggi untuk selamat, jadi tidak ada yang bisa bertahan di tanah terus. |

**Chat**

Tekan <kbd>T</kbd> untuk mengetik, <kbd>Enter</kbd> untuk mengirim, dan <kbd>Esc</kbd> untuk batal. Pesan muncul di log kiri bawah, yang memudar setelah 10 detik, dan sebagai balon di atas kepala burung pengirim. Pemain yang sedang menonton juga bisa chat. Server membuang karakter kontrol, membatasi pesan 120 karakter, dan mengizinkan maksimal 4 pesan per 6 detik. Selama mengetik, burung meluncur sendiri tanpa kendali.

**Arsitektur**

Server ([server/](server/)) memegang darah, inventori, loot, zona, damage, telur, event, petir, chat, dan leaderboard. Klien mengirim posisi 20×/detik dan arah tembakan (*hitscan* dari kamera). Server lalu menghitung siapa yang terkena, termasuk pengecekan terhalang terrain. Posisi pemain lain diinterpolasi dengan jeda 110 ms. Aturan bersama ada di [src/shared/rules.js](src/shared/rules.js).

Uji tanpa browser: `node tools/bots.mjs 3 ws://localhost:7777/ws r1 45`. Perintah ini menjalankan 3 bot yang masuk, saling tembak, dan menyelesaikan satu ronde. Uji dengan dua browser sungguhan: `node tools/mptest.mjs http://localhost:7777`.

## Kontrol

| Tombol | Aksi |
|---|---|
| W | Kepak sayap (menambah kecepatan) |
| S | Rem / mengerem udara |
| A / D, ← / → | Belok |
| ↑ / ↓ | Menunduk / mendongak |
| Spasi | Naik; di darat: lepas landas |
| Shift | Nitro jetpack (bahan bakar terisi lagi perlahan setelah 1,2 detik tidak dipakai) |
| Z | Menukik |
| C | Turun; untuk mendarat, melambat di dekat tanah |
| Mouse | Arah pandang (klik layar untuk mengunci kursor) |
| V | Kamera orang pertama / ketiga |
| T | Ganti waktu: Pagi, Siang, Sore, Senja (solo); chat (battle) |
| M | Peta mini |
| H | Bantuan |
| P | Mode foto (HUD disembunyikan) |
| R | Kembali ke titik awal (solo); makan cacing (battle) |
| Esc | Jeda (di battle, pertandingan tetap berjalan) |

Di darat, W/A/S/D dipakai untuk berjalan.

Tambahan di Battle Royale:

| Tombol | Aksi |
|---|---|
| Klik kiri / F | Tembak |
| Klik kanan | Bidik teropong (Penusuk Langit) |
| 1–4 / scroll | Ganti senjata |
| G / E / R | Telur bom / perisai gelembung / cacing sehat |
| Tab | Pilih skill orb berikutnya (yang masih ada stoknya) |
| Q | Pakai skill orb yang dipilih |
| 5 / 6 / 7 / 8 | Pakai langsung: Invisible / Kabut Asap / Mata Elang / Berak |
| B | Ejek lawan (gelembung teks di atas kepala) |
| T | Chat (Enter kirim, Esc batal) |
| L (tahan) | Papan skor |
| Enter | Host: mulai ronde sekarang |

## Struktur

```
blender/            skrip Python Blender (sumber semua aset)
  texgen.py         tekstur prosedural (kulit kayu, tanah, lumut, batu, lumpur, air, atlas daun, bulu)
  common.py         material, builder geometri, ekspor GLB
  flora.py          pohon raksasa/sedang/kanopi, palem, pakis, semak, talas, kayu tumbang, batu
  terrain.py        terrain 800 m (danau, sungai, dataran tinggi, air terjun, pegunungan)
  bird.py           burung (sayap bersegmen), bulu emas, sarang
  weapons.py        4 senjata kartun, jetpack, model loot → weapons.glb
  lod.py            LOD1/LOD2 untuk pohon, tanaman, batu (decimate bark + menipiskan kartu daun) → lods.glb
  build_all.py      menjalankan semua skrip di atas secara berurutan
public/assets/      file GLB + heightmap (terrain_height.bin) + world.json
public/textures/    tekstur terrain dan normal map air
src/
  main.js           renderer, loading, state game, loop utama
  bird.js           fisika terbang/jalan, animasi sayap, kamera
  terrain.js        shader splat terrain (triplanar untuk batu, efek basah, bayangan kanopi)
  vegetation.js     penempatan vegetasi, tabrakan, hamparan rumput di sekitar kamera (GPU)
  culling.js        culling per instance (frustum, jarak, oklusi terrain) + pemilihan LOD
  post.js           color grading + sharpening
  perf.js           profil render per kualitas + pengatur resolusi
  foliage.js        patch shader daun (angin, translusensi)
  water.js          danau reflektif (Water.js), sungai, air terjun, kabut air
  sky.js            langit, matahari, bayangan, kabut, preset waktu
  adventure.js      bulu emas, sarang, kondisi menang
  hud.js            kompas, penanda target, peta mini
  audio.js          suara prosedural (WebAudio)
  particles.js      partikel (percikan, daun, kunang-kunang)
  battle.js         klien battle royale: lobi, sinkronisasi, tembak, skill, loot, zona, HUD, penonton
  arsenal.js        senjata, jetpack berapi, tracer, ledakan, loot instanced
  remote.js         burung pemain lain (interpolasi, warna, papan nama + darah, efek Invisible)
  powers.js         skill orb: orb + pilar cahaya, asap, bom kotoran, siluet thermal, slot skill + cooldown
  icons.js          ikon SVG untuk tombol sentuh, slot skill, dan badge orb
  weather.js        visual event: hujan, peringatan dan sambaran petir, gelombang tsunami
  chat.js           log + input chat di dalam pertandingan
  touch.js          kontrol layar sentuh: joystick, geser untuk membidik, tombol di layar, giro
  hudedit.js        tata letak tombol sentuh tersimpan + editor posisi/ukuran
  net.js            klien WebSocket
  shared/rules.js   aturan bersama klien & server (senjata, loot, zona, skill)
server/
  index.js          HTTP statis + WebSocket /ws, daftar server (lobi)
  room.js           satu pertandingan: fase ronde, hitscan, damage, loot, skill orb, zona, telur, quick event, chat
  leaderboard.js    papan peringkat (JSON di DATA_DIR)
Dockerfile, docker-compose.yml   target `server` (Node) dan `web` (nginx)
nginx/default.conf  nginx: file statis di 5173, proxy /ws ke server game
tools/              skrip puppeteer (screenshot, uji fisika, uji multiplayer, perfbench) + bot WebSocket
```

## Membuat ulang aset

Buka Blender (diuji dengan 5.3), lalu jalankan:

```bash
blender --background --python blender/build_all.py
```

Bisa juga dari konsol Python Blender:

```python
import runpy
runpy.run_path(r"<path>/3d-game/blender/build_all.py")
```

Prosesnya sekitar 1 menit (atlas daun paling lama). Skrip menulis ulang `public/assets/*.glb`, `terrain_height.bin`, `world.json`, dan tekstur di `public/textures/`.

## Optimasi rendering

| Teknik | Implementasi |
|---|---|
| Frustum culling | Per instance tanaman, dicek terhadap sudut pandang horizontal kamera ([src/culling.js](src/culling.js)). Kamera refleksi memakai arah yang sama sehingga hasilnya tetap valid. Terrain dipecah menjadi 4×4 chunk agar kamera utama, shadow, dan refleksi masing-masing membuang chunk di luar pandangan. |
| Distance culling | Tanaman kecil hilang setelah 170–190 m. Pohon dan batu hilang di jarak tempat kabut sudah menutupi ~98,5%, sehingga jaraknya mengikuti waktu (Senja lebih pendek). |
| Occlusion culling | Pohon di balik bukit/gunung (jarak > 140 m) dibuang. Pengecekan memakai garis pandang ke grid tinggi *minimum* terrain (konservatif) dan disebar 700 tes per frame. Terrain dan langit digambar setelah pohon supaya early-z melewati piksel yang tertutup. |
| Rumput | Instanced, dipecah menjadi 4×4 petak yang masing-masing di-frustum-cull (6 ribu, 10 ribu, 24 ribu, atau 48 ribu rumpun untuk ponsel, low, medium, dan high). Setiap rumpun berisi 7 bilah (35 segitiga), atau 4 bilah (12 segitiga) di ponsel dan low. Rumpun disebar di persegi 64–144 m yang mengikuti kamera. Rumpun yang keluar dari satu sisi muncul lagi di sisi seberang, jadi tidak ada data yang diperbarui per frame. Tinggi tanah dan kepadatan dibaca dari tekstur di vertex shader: tidak ada rumput di air, tebing, dan aliran sungai dataran tinggi, dan rumput lebih jarang di bawah kanopi. Rumpun mengecil ke tepi area, tidak dirender di atas 90 m, dan tidak ikut pantulan air. Biayanya sekitar 0,8 ms per frame pada kualitas medium. |
| Backface culling | Batang, kayu, dan batu memakai `FrontSide`. Daun tetap dua sisi. |
| LOD | 3 level untuk pohon, batu, dan kayu; 2 level untuk tanaman kecil. Dibuat di Blender ([blender/lod.py](blender/lod.py)), dengan histeresis 4 m agar tidak berkedip. |
| Culling per pass | Tanaman kecil tidak ikut refleksi air (layer 1). Pohon di luar pandangan yang masih dalam jangkauan bayangan dirender hanya ke shadow map sebagai proxy (layer 2), sehingga bayangan tetap lengkap. Pass refleksi dilewati jika tidak ada petak air di layar. |

Culling hanya dihitung ulang saat kamera bergerak, dengan biaya sekitar 0,3 ms CPU untuk ~5.300 instance.

Chunk loading / world streaming tidak dipakai. Peta hanya 800 m dan semua aset hasil build hanya 5–7 MB, jadi semuanya muat di memori. Streaming hanya menghemat memori dan waktu muat, tidak menaikkan FPS. Efek yang mirip (hanya bagian di sekitar pemain yang diproses GPU) sudah tercapai lewat culling di atas.

## Catatan performa

Di GPU terintegrasi (Intel Arc), kualitas `medium` berjalan sekitar 55–60 fps (sebelum optimasi 43 fps). Segitiga per frame turun dari 5,8 juta menjadi 1,3–1,7 juta.

Color grading (kontras dan saturasi) dihitung di dalam tone mapping ([src/post.js](src/post.js)), jadi tidak ada pass tambahan. Pengaturan per kualitas ada di [src/perf.js](src/perf.js):

| | Ponsel (low + layar sentuh) | `low` | `medium` | `high` |
|---|---|---|---|---|
| Pixel ratio maks. | 1 | 1 | 1,25 | 2 |
| MSAA | – | – | ya | target HDR + sharpening |
| Bayangan | 1024 px, 70 m, tiap 2 frame | 1024 px, 80 m, tiap 2 frame | 2048 px, tiap 2 frame | 4096 px, tiap frame |
| Danau | pantulan langit (tanpa pass refleksi) | pantulan langit | refleksi 384 px, tiap 2 frame | refleksi 1024 px |
| Vegetasi | 40%, LOD lebih dekat | 45% | 75% | 100% |
| Terrain | shader ringan (±8 sampel tekstur, tanpa normal map) | ringan | penuh | penuh |

Pada frame yang bayangannya tidak diperbarui, refleksi danau (medium) yang dirender, jadi beban keduanya bergantian.

**Resolusi** (menu Opsi / Jeda, `?res=`): Otomatis, 100%, 85%, 70%, atau 50% dari pixel ratio kualitas. Mode Otomatis (default di layar sentuh) menurunkan skala 10% saat fps < 45 dan menaikkannya lagi 5% setelah 3 detik di atas 56 fps, dengan batas bawah 60%.

Hasil `node tools/perfbench.mjs` (rata-rata 8 frame, pose di atas hutan), sebelum → sesudah:

| | Draw call | Segitiga | Pass render |
|---|---|---|---|
| Desktop `low` | 224 → 134 | 1,38 jt → 0,58 jt | 2 → 1 |
| Ponsel `low` | 233 → 132 | 1,45 jt → 0,54 jt | 2 → 1 |
| Desktop `medium` | 241 → 177 | 2,40 jt → 1,64 jt | 2 → 1,5 |
| Desktop `high` | 263 → 273 | 3,85 jt → 3,32 jt | 4 → 4 |

Fps di puppeteer headless terkunci vsync (60), jadi yang dibandingkan hanya jumlah draw call, segitiga, dan pass. Fps sebenarnya perlu dicek di perangkat.
