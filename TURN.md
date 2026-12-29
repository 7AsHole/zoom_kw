# Konfigurasi relai TURN

Aplikasi memakai STUN dan mencoba koneksi langsung jika relai belum tersedia.
Untuk memakai relai, arahkan `VITE_TURN_ENDPOINT` di `.env.local` atau konfigurasi build ke layanan kredensial TURN Anda, misalnya `/api/turn`. Mulai ulang Vite atau buat ulang build setelah mengubahnya.

Layanan tersebut harus menerima GET dan merespons dengan JSON seperti berikut.

```json
{
  "iceServers": [{
    "urls": ["turn:relay.example.org:3478?transport=udp", "turns:relay.example.org:443?transport=tcp"],
    "username": "<nama pengguna sementara>",
    "credential": "<kredensial sementara>"
  }]
}
```

Ganti alamat contoh dengan alamat relai yang tersedia. Gunakan HTTPS untuk layanan kredensial. Simpan rahasia permanen di server, batasi akses ke layanan, dan nonaktifkan cache respons. Klien mengambil kredensial setiap kali bergabung. Masa berlakunya perlu mencakup durasi panggilan dan penyambungan ulang.

Untuk memeriksa relai, uji dua perangkat di jaringan berbeda dan lihat pasangan kandidat terpilih di `chrome://webrtc-internals`. Jenis kandidat `relay` menunjukkan bahwa koneksi memakai TURN. Koneksi langsung yang berhasil belum membuktikan relai berfungsi.

## Pembaruan aplikasi

Aktifkan Anonymous di Firebase Authentication. Saat tidak ada panggilan aktif, terbitkan isi firestore.rules dan rilis aplikasi baru bersamaan. Hapus aturan lama yang mengizinkan semua akses. Minta pengguna memuat ulang aplikasi dan membuat panggilan baru. ID lama tidak berlaku karena format ruang berubah.

Setiap halaman masuk otomatis sebagai tamu saat pengguna mulai atau bergabung. Siapa pun dengan ID ruang dan sesi tamu bisa melihat daftar peserta. Setiap ruang menampung hingga sembilan ID tamu. Menutup tab tanpa menekan tombol keluar dapat menahan satu tempat hingga masa tunggu 45 detik berakhir dan pembersihan berikutnya berjalan.
