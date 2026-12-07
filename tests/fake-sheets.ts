/**
 * Fake Google Sheets in-memory yang meniru bentuk respons googleapis.
 * Dipakai oleh test integrasi API agar alur simpan/riwayat bisa diuji
 * tanpa kredensial asli.
 */
export interface FakeSheet {
  title: string;
  /** Baris pertama = header. */
  values: string[][];
}

export class FakeSheets {
  sheets = new Map<string, FakeSheet>();
  /** Catat semua append agar test bisa memeriksa isi baris. */
  appends: { worksheet: string; values: unknown[][] }[] = [];

  constructor(init: { title: string; values: string[][] }[]) {
    for (const s of init) {
      this.sheets.set(s.title, {
        title: s.title,
        values: s.values.map((r) => [...r]),
      });
    }
  }

  private norm(range: string): { title: string; a1: string } {
    const m = range.match(/^'?([^'!]+)'?!(.*)$/);
    if (!m) return { title: range, a1: "A:ZZ" };
    return { title: m[1], a1: m[2] };
  }

  getSpreadsheet() {
    return {
      data: {
        sheets: [...this.sheets.values()].map((s) => ({
          properties: { title: s.title },
        })),
      },
    };
  }

  getValues(range: string) {
    const { title } = this.norm(range);
    const sheet = this.sheets.get(title);
    if (!sheet) {
      const err = new Error(`Unable to parse range: ${range}`) as Error & {
        code: number;
      };
      err.code = 400;
      throw err;
    }
    return { data: { values: sheet.values.map((r) => [...r]) } };
  }

  append(range: string, values: unknown[][]) {
    const { title } = this.norm(range);
    const sheet = this.sheets.get(title);
    if (!sheet) {
      const err = new Error(`Requested entity was not found.`) as Error & {
        code: number;
      };
      err.code = 404;
      throw err;
    }
    this.appends.push({ worksheet: title, values });
    const start = sheet.values.length + 1;
    for (const row of values) {
      sheet.values.push(row.map((v) => (v === null || v === undefined ? "" : String(v))));
    }
    return {
      data: {
        updates: {
          updatedRange: `'${title}'!A${start}:Z${start + values.length - 1}`,
        },
      },
    };
  }

  update(range: string, values: unknown[][]) {
    const { title } = this.norm(range);
    const sheet = this.sheets.get(title);
    if (!sheet) throw new Error("not found");
    sheet.values[0] = values[0].map((v) => String(v ?? ""));
    return { data: {} };
  }

  addSheet(title: string) {
    this.sheets.set(title, { title, values: [] });
  }

  /** Baris data (tanpa header) sebuah worksheet. */
  rowsOf(title: string): string[][] {
    return this.sheets.get(title)?.values.slice(1) ?? [];
  }
}

/** Bangun objek yang menyerupai `google.sheets({version:'v4'})`. */
export function fakeClient(fake: FakeSheets) {
  return fakeClientGetter(() => fake);
}

/**
 * Versi yang membaca instance fake secara dinamis setiap pemanggilan.
 * Diperlukan karena src/lib/google.ts meng-cache klien Sheets, sehingga
 * test yang mengganti instance fake per-kasus tetap terlayani.
 */
export function fakeClientGetter(dapatkan: () => FakeSheets) {
  const f = () => dapatkan();
  return {
    spreadsheets: {
      get: async () => f().getSpreadsheet(),
      batchUpdate: async ({
        requestBody,
      }: {
        requestBody: { requests: { addSheet: { properties: { title: string } } }[] };
      }) => {
        for (const r of requestBody.requests) {
          f().addSheet(r.addSheet.properties.title);
        }
        return { data: {} };
      },
      values: {
        get: async ({ range }: { range: string }) => f().getValues(range),
        append: async ({
          range,
          requestBody,
        }: {
          range: string;
          requestBody: { values: unknown[][] };
        }) => f().append(range, requestBody.values),
        update: async ({
          range,
          requestBody,
        }: {
          range: string;
          requestBody: { values: unknown[][] };
        }) => f().update(range, requestBody.values),
      },
    },
  };
}

/* -------------------------------------------------------------------------- *
 * Data awal yang meniru spreadsheet berjalan
 * -------------------------------------------------------------------------- */

export function spreadsheetContoh() {
  return [
    {
      title: "DB_Master",
      values: [
        ["Kode Raw Body", "Nama Produk", "Kategori", "Buyer", "Nama produk by Buyer", "SKU"],
        ["RB103002", "Sendok Oval", "Kitchenware", "MR DIY", "KWAS SENDOK MASAK", "3106613"],
        ["RB201001", "Talenan Lubang Oval", "Kitchenware", "MR DIY", "CUTTING BOARD", "3106617"],
        ["RB201002", "Talenan Besar MR DIY", "Kitchenware", "PENDOPO", "BOARD 40x25", "3107244"],
      ],
    },
    {
      title: "LOG_Internal",
      values: [
        ["ID Transaksi", "Tanggal", "Kode SKU", "Nama Produk", "Pengirim", "Penerima", "PIC", "Qty", "KET", "Warna", "Timestamp", "Idempotency Key"],
      ],
    },
    {
      title: "LOG_PreFinishing",
      values: [
        ["ID Transaksi", "Tanggal", "Kode SKU", "Nama Produk", "Nama Vendor", "Status Gerakan", "Qty", "Keterangan", "Bahan", "PIC", "Timestamp", "Idempotency Key"],
      ],
    },
    {
      title: "LOG_Finishing",
      values: [
        ["ID Transaksi", "Tanggal", "Kode SKU", "Nama Produk", "Nama Vendor Finishing", "Status Gerakan", "Qty", "Keterangan", "Warna", "Asal", "PIC", "Timestamp", "Idempotency Key"],
      ],
    },
    {
      title: "LOG_Penjualan",
      values: [
        ["ID Transaksi", "Tanggal", "Nama Buyer / No. PO", "Kode SKU", "Nama Produk", "Qty Dikirim", "Keterangan", "Warna", "Invoice", "PIC", "Timestamp", "Idempotency Key"],
      ],
    },
    {
      title: "Table4",
      values: [
        ["Kode SKU", "nama barang", "Attribute", "Value"],
        ["3106613", "Sendok Oval", "Londo", "1750"],
        ["3106613", "Sendok Oval", "Titik PWJ", "0"],
      ],
    },
    {
      title: "Table5",
      values: [
        ["Kode SKU", "nama barang", "Attribute", "Value"],
        ["3106613", "Sendok Oval", "Aris", "0"],
      ],
    },
  ];
}
