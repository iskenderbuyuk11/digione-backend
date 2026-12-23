import { csvCell } from "./csv.js";
import { fail, transaction } from "./db.js";

const states = new Map(
  Object.entries({
    pending: "Gözləyir",
    unpaid: "Ödənilməyib",
    paid: "Ödənilib",
    payment_confirmed: "Ödəniş təsdiqlənib",
    preparing: "Hazırlanır",
    delivering: "Təhvil verilir",
    completed: "Tamamlanıb",
    failed: "Uğursuz",
    refund_pending: "Geri ödəniş gözləyir",
    refunded: "Geri ödənilib",
    cancelled: "Ləğv edilib",
    active: "Aktiv",
    inactive: "Deaktiv",
    true: "Aktiv",
    false: "Deaktiv",
    suspended: "Dayandırılıb",
    expired: "Vaxtı bitib",
    expiring: "Bitmək üzrə",
    published: "Yayımlanıb",
    draft: "Qaralama",
    scheduled: "Planlaşdırılıb",
    hidden: "Gizlədilib",
    ready: "Hazırdır",
    claimed: "Qəbul edilib",
    accepted: "Qəbul edilib",
    unclaimed: "Tələb gözlənilir",
    requested: "Tələb göndərilib",
    none: "Qeydə alınıb",
  }),
);
const dates = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Baku",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const moneyFormat = '#,##0.00 "AZN"';
function valueOf(v, type, excel) {
  if (v === undefined || v === null || v === "") return null;
  if (type === "date") {
    const source = new Date(v);
    if (!Number.isFinite(+source)) return String(v);
    // Excel's native serial dates have no timezone. Render Baku wall time.
    const [day, time] = dates.format(source).split(" ");
    return excel
      ? new Date(day + "T" + time + "Z")
      : day.split("-").reverse().join(".") + " " + time;
  }
  if (type === "status") return states.get(String(v)) || String(v);
  if (type === "bool") return v === true || v === "true" ? "Bəli" : "Xeyr";
  if (
    ["cents", "money", "number", "percent"].includes(type) &&
    Number.isFinite(Number(v))
  ) {
    const n = Number(v) / (["cents", "percent"].includes(type) ? 100 : 1);
    return excel
      ? n
      : type === "percent"
        ? String(v) + "%"
        : type === "number"
          ? n
          : n.toFixed(2);
  }
  // Only send primitive cell values. Never interpret input as an Excel formula/hyperlink object.
  const str = typeof v === "object" ? JSON.stringify(v) : String(v);
  return excel
    ? str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").slice(0, 32767)
    : str;
}
const fill = (argb) => ({
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF" + argb },
});
const font = (argb, bold = false) => ({
  name: "Calibri",
  size: 11,
  bold,
  color: { argb: "FF" + argb },
});
const statusStyle = (value) => {
  if (
    /^(active|true|ready|paid|completed|payment_confirmed|published|accepted|claimed)$/.test(
      value,
    )
  )
    return ["DCFCE7", "166534"];
  if (
    /^(cancelled|failed|expired|suspended|false|refunded|hidden)$/.test(value)
  )
    return ["FEE2E2", "991B1B"];
  return ["FEF3C7", "854D0E"];
};

export async function spreadsheetWriter(stream, columns, excel) {
  const header = columns.map(([, label]) => label);
  const types = (row) =>
    columns.map(([, , type]) =>
      type === "discount"
        ? row.type === "percent"
          ? "percent"
          : "money"
        : type,
    );
  if (!excel) {
    const line = async (values) => {
      if (stream.destroyed) throw Error("Download closed");
      if (!stream.write(values.map(csvCell).join(",") + "\r\n"))
        await new Promise((resolve, reject) => {
          const closed = () => {
            stream.off("drain", drained);
            reject(Error("Download closed"));
          };
          const drained = () => {
            stream.off("close", closed);
            resolve();
          };
          stream.once("close", closed);
          stream.once("drain", drained);
        });
    };
    stream.write("\ufeff");
    await line(header);
    return {
      async add(row) {
        const formats = types(row);
        await line(
          columns.map(([key], i) => valueOf(row[key], formats[i], false)),
        );
      },
      async finish() {
        stream.end();
      },
    };
  }
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream,
    useStyles: true,
    useSharedStrings: false,
  });
  book.creator = "DIGIONE";
  let sheet,
    number = 0,
    rows = 0;
  const totals = columns.map(() => 0);
  const newSheet = () => {
    sheet = book.addWorksheet("Hesabat " + ++number, {
      views: [{ state: "frozen", ySplit: 1, showGridLines: false }],
    });
    sheet.columns = columns.map(([, label, type, width]) => ({
      width: Math.min(
        60,
        Math.max(width || 0, label.length + 6, type === "date" ? 24 : 20),
      ),
    }));
    const h = sheet.addRow(header);
    h.height = 32;
    h.eachCell((cell) => {
      cell.fill = fill("161616");
      cell.font = font("FFDA35", true);
      cell.alignment = { vertical: "middle", wrapText: true, indent: 1 };
    });
    h.commit();
    rows = 0;
    totals.fill(0);
  };
  function closeSheet() {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: rows + 1, column: columns.length },
    };
    if (rows && columns.some((c) => c[4])) {
      const total = sheet.addRow(
        columns.map((c, i) =>
          i === 0
            ? "Yekun"
            : c[4]
              ? {
                  result: totals[i] / (c[2] === "number" ? 1 : 100),
                  formula:
                    "SUBTOTAL(109," +
                    sheet.getColumn(i + 1).letter +
                    "2:" +
                    sheet.getColumn(i + 1).letter +
                    (rows + 1) +
                    ")",
                }
              : "",
        ),
      );
      total.height = 25;
      total.eachCell((cell, index) => {
        cell.fill = fill("FFDE47");
        cell.font = font("121212", true);
        if (columns[index - 1][4] && columns[index - 1][2] !== "number")
          cell.numFmt = moneyFormat;
      });
      total.commit();
    }
    sheet.commit();
  }
  newSheet();
  return {
    async add(row) {
      if (rows === 1048574) {
        closeSheet();
        newSheet();
      }
      const formats = types(row);
      const r = sheet.addRow(
        columns.map(([key], i) => valueOf(row[key], formats[i], true)),
      );
      rows++;
      r.height = 22;
      r.eachCell({ includeEmpty: true }, (cell, index) => {
        const [key] = columns[index - 1],
          type = formats[index - 1];
        if (columns[index - 1][4] && typeof cell.value === "number") {
          // Accumulate monetary subtotals in integer qəpik for non-calculating viewers.
          totals[index - 1] +=
            type === "number" ? cell.value : Math.round(cell.value * 100);
        }
        cell.alignment = { vertical: "middle", indent: 1 };
        if (rows % 2 === 0) cell.fill = fill("F4F5F7");
        if (type === "status" && cell.value !== null) {
          const [bg, fg] = statusStyle(String(row[key]));
          cell.fill = fill(bg);
          cell.font = font(fg, true);
        }
        if (type === "money" || type === "cents") cell.numFmt = moneyFormat;
        else if (type === "date") cell.numFmt = "dd.mm.yyyy hh:mm:ss";
        else if (type === "percent") cell.numFmt = "0.00%";
        else if (type !== "number") cell.numFmt = "@";
      });
      r.commit();
    },
    async finish() {
      closeSheet();
      await book.commit();
    },
  };
}

export function exportQuery(query) {
  const format = query.format || "csv",
    scope = query.scope || "filtered";
  if (
    !["csv", "xlsx"].includes(format) ||
    !["all", "filtered", "selected"].includes(scope)
  )
    fail(422, "İxrac formatını və əhatəsini yoxlayın.");
  const ids = scope === "selected" ? [].concat(query.id || []) : [];
  if (
    scope === "selected" &&
    (!ids.length ||
      ids.length > 10000 ||
      ids.some(
        (id) =>
          typeof id !== "string" || !id || id.length > 250 || id.includes("\0"),
      ))
  )
    fail(422, "İxrac üçün 1–10 000 qeyd seçin.");
  return { format, scope, ids, filters: scope === "filtered" ? query : {} };
}

// The cursor keeps a single database snapshot without loading the entire result in memory.
export async function sendTable(res, options, source, log) {
  const { format, scope, ids } = options;
  const { columns, file, sql, values, order, id, map } = source;
  const args = [...values];
  const selected = ids.length
    ? " AND " + id + "::text=ANY($" + args.push(ids) + "::text[])"
    : "";
  let writer;
  try {
    await transaction(async (client) => {
      await client.query(
        "DECLARE report NO SCROLL CURSOR FOR " +
          sql +
          selected +
          " ORDER BY " +
          order,
        args,
      );
      let count = 0;
      while (true) {
        if (res.destroyed) throw Error("Download closed");
        const { rows } = await client.query("FETCH FORWARD 250 FROM report");
        if (!writer) {
          res
            .set("Cache-Control", "private, no-store")
            .attachment(file + "." + format)
            .type(
              format === "csv"
                ? "text/csv; charset=utf-8"
                : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            );
          writer = await spreadsheetWriter(res, columns, format === "xlsx");
        }
        for (const row of rows) await writer.add(map ? map(row) : row);
        count += rows.length;
        if (rows.length < 250) break;
      }
      await log(client, { format, scope, count });
    });
    await writer.finish();
  } catch (error) {
    if (res.headersSent) res.destroy(error);
    else {
      res.removeHeader("Content-Disposition");
      res.removeHeader("Content-Type");
      throw error;
    }
  }
}
