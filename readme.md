# Transporter Controller

Antarmuka web dan simulator interaktif untuk mengontrol **Transporter Robot** secara *real-time* melalui **Web Bluetooth (BLE UART)**, keyboard, analog stick, maupun gamepad.

## Fitur Utama

* **Kontrol Multi-Perangkat:** Mendukung D-Pad layar sentuh, analog stick virtual, keyboard (`WASD` / tombol panah), hingga stik gamepad fisik.
* **Simulator Arena & Misi:** Arena `1440 x 1024` dengan 4 kotak kargo, timer misi, catatan waktu tercepat (*best time*), jejak lintasan (*trail*), titik *waypoint*, serta pilihan level rintangan.
* **Koneksi Web Bluetooth (BLE):** Mendukung pengiriman karakter perintah ke modul BLE UART (`FFE0` / Nordic NUS) beserta log komunikasi `TX / RX`.
* **Keamanan & Preset Kecepatan:** Dilengkapi tombol *Emergency Stop* (`Esc` / `X`), konfirmasi reset ganda pada tombol *Home*, serta 3 pilihan tingkat kecepatan (`LOW`, `MED`, `HIGH`).

## Susunan File

* `index.html` — Halaman login, tata letak controller bergaya Joy-Con, kanvas simulator, serta panel log dan panduan.
* `style.css` — Desain antarmuka, animasi tombol, indikator baterai/jaringan, dan responsivitas layar.
* `script.js` — Logika autentikasi, koneksi Web Bluetooth, pemrosesan input kontrol, dan simulasi pergerakan robot.

## Cara Menggunakan

1. Buka folder proyek di **Visual Studio Code**, lalu jalankan menggunakan ekstensi **Live Server** (atau akses lewat `http://localhost` / `https://` agar fitur Web Bluetooth aktif di Chrome atau Edge).
2. Masuk pada halaman login memakai akun bawaan (`admin` / `admin123`) yang dapat diubah pada bagian `CONFIG.LOGIN` di `script.js`.
3. Klik **Hubungkan Bluetooth** untuk menyambungkan ke robot fisik, atau langsung gunakan simulator di layar.

## Ringkasan Kontrol

| Aksi | Tombol / Pintasan |
| :--- | :--- |
| Gerak Maju, Mundur, Kiri, Kanan | `W` `A` `S` `D` / Tombol Panah / Analog Kiri |
| Tutup Capit (*Grip*) / Buka Capit (*Release*) | `G` / `R` |
| Berhenti Instan | `Spasi` |
| *Emergency Stop* (Aktif / Reset) | `Esc` atau `X` |
| Ubah Kecepatan (`LOW` / `MED` / `HIGH`) | `1` / `2` / `3` |
| Mode Otomatis / *Waypoint* | `P` atau tombol **AUTO** |
| Buka Terminal & Log `TX / RX` | `L` atau tombol **LOG** |
| Reset Simulator | Klik tombol **Home** 2 kali |

## Daftar Perintah Serial (`script.js`)

Karakter yang dikirimkan ke mikrokontroler dapat disesuaikan pada objek `CONFIG.COMMANDS`:

* **Pergerakan:** `F` (maju), `B` (mundur), `L` (kiri), `R` (kanan), `S` (berhenti), serta diagonal `G`, `I`, `H`, `J`.
* **Aktuator & Sistem:** `C` (*grip*), `O` (*release*), `X` (*e-stop*), `Z` (*reset e-stop*), dan `1`–`3` (level kecepatan).
