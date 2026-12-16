"""A4 PDF rendering of order documents (quote, proforma invoice, invoice) with fpdf2.

The renderer only reads plain data (the document's own fields plus its frozen snapshot),
so an issued document always renders the same way and a preview needs no database row.
"""
import datetime
import io
import re
from decimal import Decimal

import treepoem
from django.utils.text import slugify
from fpdf import FPDF
from text_unidecode import unidecode

from nextintranet_backend.labels.base import DEFAULT_FONT_FAMILY as FONT
from nextintranet_backend.labels.base import ensure_unicode_fonts

from .calc import money, to_decimal
from .models import Delivery, DeliveryStatus, DocumentStatus, DocumentType, OrderDocument

MARGIN = 14
PAGE_BOTTOM = 18
# Wide enough for the VAT recap with a currency after every amount.
TOTALS_WIDTH = 92
QR_SIZE = 32

LABELS = {
    "cs": {
        "quote": "Nabídka",
        "proforma": "Zálohová faktura",
        "invoice": "Faktura",
        "invoice_tax": "Faktura – daňový doklad",
        "number": "č.",
        "preview": "NÁHLED",
        "cancelled": "STORNO",
        "replaced": "NAHRAZENO",
        "seller": "Dodavatel",
        "customer": "Odběratel",
        "company_id": "IČO",
        "vat_id": "DIČ",
        "not_vat_payer": "Neplátce DPH",
        "issue_date": "Datum vystavení",
        "due_date": "Datum splatnosti",
        "taxable_date": "Datum zdan. plnění",
        "valid_until": "Platnost nabídky do",
        "payment_method": "Forma úhrady",
        "bank_account": "Číslo účtu",
        "bank": "Banka",
        "iban": "IBAN",
        "swift": "SWIFT/BIC",
        "variable_symbol": "Variabilní symbol",
        "order_number": "Zakázka",
        "customer_reference": "Objednávka",
        "item": "Položka",
        "quantity": "Množství",
        "unit": "MJ",
        "unit_price": "Cena/MJ",
        "discount": "Sleva",
        "vat": "DPH",
        "line_total": "Celkem",
        "line_total_net": "Bez DPH",
        "vat_rate": "Sazba DPH",
        "vat_base": "Základ",
        "with_vat": "S DPH",
        "sum_with_vat": "Celkem s DPH",
        "sum_total": "Celkem",
        "advance_paid": "Uhrazeno zálohou",
        "total_due": "K úhradě",
        "proforma_notice": "Zálohová faktura není daňovým dokladem.",
        "non_payer_notice": "Dodavatel není plátcem DPH.",
        "do_not_pay": "Uhrazeno zálohou – neplaťte.",
        "qr_payment": "QR platba",
        "issued_by": "Vystavil",
        "page": "Strana",
        "delivery": "Dodací list",
        "deliver_to": "Místo dodání",
        "dispatch_date": "Datum odeslání",
        "carrier": "Dopravce",
        "parcels": "Zásilky",
        "parcel": "Zásilka",
        "ordered": "Objednáno",
        "left": "Zbývá dodat",
        "partial_notice": "Částečná dodávka – zbývající položky dodáme samostatně.",
        "received_by": "Převzal (jméno, datum, podpis)",
        "phone": "Tel.",
    },
    "en": {
        "quote": "Quotation",
        "proforma": "Proforma invoice",
        "invoice": "Invoice",
        "invoice_tax": "Invoice – tax document",
        "number": "No.",
        "preview": "PREVIEW",
        "cancelled": "CANCELLED",
        "replaced": "REPLACED",
        "seller": "Seller",
        "customer": "Customer",
        "company_id": "Company ID",
        "vat_id": "VAT ID",
        "not_vat_payer": "Not a VAT payer",
        "issue_date": "Issue date",
        "due_date": "Due date",
        "taxable_date": "Date of taxable supply",
        "valid_until": "Valid until",
        "payment_method": "Payment method",
        "bank_account": "Account number",
        "bank": "Bank",
        "iban": "IBAN",
        "swift": "SWIFT/BIC",
        "variable_symbol": "Variable symbol",
        "order_number": "Order",
        "customer_reference": "Your reference",
        "item": "Item",
        "quantity": "Quantity",
        "unit": "Unit",
        "unit_price": "Unit price",
        "discount": "Discount",
        "vat": "VAT",
        "line_total": "Total",
        "line_total_net": "Excl. VAT",
        "vat_rate": "VAT rate",
        "vat_base": "Base",
        "with_vat": "Incl. VAT",
        "sum_with_vat": "Total incl. VAT",
        "sum_total": "Total",
        "advance_paid": "Advance paid",
        "total_due": "Amount due",
        "proforma_notice": "A proforma invoice is not a tax document.",
        "non_payer_notice": "The seller is not a VAT payer.",
        "do_not_pay": "Settled by the advance payment – do not pay.",
        "qr_payment": "QR payment",
        "issued_by": "Issued by",
        "page": "Page",
        "delivery": "Delivery note",
        "deliver_to": "Deliver to",
        "dispatch_date": "Dispatch date",
        "carrier": "Carrier",
        "parcels": "Parcels",
        "parcel": "Parcel",
        "ordered": "Ordered",
        "left": "Still to deliver",
        "partial_notice": "Partial delivery – the remaining items follow separately.",
        "received_by": "Received by (name, date, signature)",
        "phone": "Phone",
    },
}

CURRENCY_SYMBOLS = {"cs": {"CZK": "Kč", "EUR": "€"}, "en": {"EUR": "€"}}


# -- formatting ---------------------------------------------------------

def _localize_number(text: str, lang: str) -> str:
    """'1,234.50' -> '1 234,50' for Czech; English keeps the default grouping."""
    if lang == "cs":
        return text.replace(",", " ").replace(".", ",")
    return text


def fmt_amount(value, lang: str) -> str:
    return _localize_number(f"{money(value):,.2f}", lang)


def currency_symbol(currency: str, lang: str) -> str:
    return CURRENCY_SYMBOLS.get(lang, {}).get(currency, currency)


def fmt_money(value, currency: str, lang: str) -> str:
    return f"{fmt_amount(value, lang)} {currency_symbol(currency, lang)}".strip()


def _trim_decimal(value, min_places: int, max_places: int) -> str:
    text = f"{to_decimal(value):,.{max_places}f}"
    whole, _, fraction = text.partition(".")
    fraction = fraction.rstrip("0").ljust(min_places, "0")
    return f"{whole}.{fraction}" if fraction else whole


def fmt_quantity(value, lang: str) -> str:
    return _localize_number(_trim_decimal(value, 0, 3), lang)


def fmt_unit_price(value, lang: str) -> str:
    return _localize_number(_trim_decimal(value, 2, 4), lang)


def fmt_percent(value, lang: str) -> str:
    return f"{_localize_number(_trim_decimal(value, 0, 2), lang)} %"


def fmt_date(value, lang: str) -> str:
    if not value:
        return ""
    if isinstance(value, str):
        value = datetime.date.fromisoformat(value)
    return value.strftime("%d.%m.%Y") if lang == "cs" else value.strftime("%d %b %Y")


# -- payment QR ---------------------------------------------------------

def czech_account_to_iban(account: str) -> str:
    """'19-2000145399/0800' -> 'CZ6508000000192000145399'; empty string if it is not a Czech account."""
    match = re.fullmatch(r"\s*(?:(\d{1,6})\s*-\s*)?(\d{1,10})\s*/\s*(\d{4})\s*", account or "")
    if not match:
        return ""
    prefix, number, bank = match.groups()
    bban = f"{bank}{(prefix or '').zfill(6)}{number.zfill(10)}"
    check = 98 - int(f"{bban}123500") % 97
    return f"CZ{check:02d}{bban}"


def seller_iban(seller: dict) -> str:
    iban = re.sub(r"\s", "", seller.get("iban") or "").upper()
    return iban or czech_account_to_iban(seller.get("bank_account") or "")


def printed_iban(seller: dict, currency: str) -> str:
    """The IBAN to print: the one entered, or for a payment in a foreign currency the one
    derived from the Czech account number, because a payer abroad cannot use the local form."""
    entered = (seller.get("iban") or "").strip()
    if entered or currency == "CZK":
        return entered
    derived = czech_account_to_iban(seller.get("bank_account") or "")
    return " ".join(derived[index:index + 4] for index in range(0, len(derived), 4))


def payment_method_of(data: dict) -> dict:
    """The payment method a document was issued with: its names and whether it is a bank transfer."""
    method = data.get("payment_method")
    if isinstance(method, dict):
        return method
    return {"name": "Bankovním převodem", "name_en": "Bank transfer", "is_transfer": True}


def payment_method_label(data: dict) -> str:
    method = payment_method_of(data)
    if data.get("language") == "en":
        return method.get("name_en") or method.get("name") or ""
    return method.get("name") or ""


def payment_qr_payload(data: dict) -> str | None:
    """Payment QR for the amount due, always in the document's own currency.

    The account's currency does not matter: a CZK account takes a EUR payment, so nothing
    is converted. Czech documents carry the Czech "QR platba" (SPAYD), which names the
    currency; English documents in EUR carry the SEPA (EPC) code that banks abroad read.
    """
    if data["doc_type"] not in (DocumentType.PROFORMA, DocumentType.INVOICE):
        return None
    if not payment_method_of(data).get("is_transfer"):
        return None
    amount = money(data["amount_due"])
    iban = seller_iban(data["seller"])
    currency = (data.get("currency") or "").upper()
    if amount <= 0 or not iban or not re.fullmatch(r"[A-Z]{3}", currency):
        return None

    swift = re.sub(r"\s", "", data["seller"].get("swift") or "").upper()
    message = unidecode(f"{LABELS[data['language']][data['doc_type']]} {data['number']}").replace("*", " ")
    if currency == "EUR" and data["language"] == "en":
        name = unidecode(data["seller"].get("name") or "")[:70]
        return "\n".join(["BCD", "002", "1", "SCT", swift, name, iban, f"EUR{amount:.2f}", "", "", message[:140]])

    parts = ["SPD", "1.0", f"ACC:{iban}{'+' + swift if swift else ''}", f"AM:{amount:.2f}", f"CC:{currency}"]
    if data.get("variable_symbol"):
        parts.append(f"X-VS:{data['variable_symbol']}")
    if data.get("due_date"):
        parts.append(f"DT:{_as_date(data['due_date']):%Y%m%d}")
    parts.append(f"MSG:{message[:60]}")
    return "*".join(parts)


def _as_date(value) -> datetime.date:
    return datetime.date.fromisoformat(value) if isinstance(value, str) else value


def _qr_image(payload: str) -> io.BytesIO:
    image = treepoem.generate_barcode(barcode_type="qrcode", data=payload, options={"eclevel": "M"}).convert("1")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    buffer.seek(0)
    return buffer


# -- document -----------------------------------------------------------

def document_render_data(document: OrderDocument, preview: bool = False) -> dict:
    return {
        **document.snapshot,
        "doc_type": document.doc_type,
        "number": document.number,
        "status": document.status,
        "issue_date": document.issue_date,
        "due_date": document.due_date,
        "taxable_date": document.taxable_date,
        "valid_until": document.valid_until,
        "variable_symbol": document.variable_symbol,
        "currency": document.currency,
        "preview": preview,
    }


def document_title(data: dict) -> str:
    labels = LABELS[data["language"]]
    if data["doc_type"] == DocumentType.INVOICE and data["seller"].get("is_vat_payer"):
        return labels["invoice_tax"]
    return labels[data["doc_type"]]


def document_filename(document: OrderDocument) -> str:
    data = document_render_data(document)
    return f"{slugify(document_title(data))}-{slugify(document.number) or 'preview'}.pdf"


class DocumentPDF(FPDF):
    def __init__(self, data: dict):
        super().__init__(orientation="P", unit="mm", format="A4")
        ensure_unicode_fonts(self)
        self.data = data
        self.lang = data["language"] if data.get("language") in LABELS else "cs"
        self.t = LABELS[self.lang]
        self.currency = data["currency"]
        self.vat_payer = bool(data["seller"].get("is_vat_payer"))
        self.payable = data["doc_type"] in (DocumentType.PROFORMA, DocumentType.INVOICE)
        self._table_columns = None
        self.set_margins(MARGIN, MARGIN, MARGIN)
        self.set_auto_page_break(auto=False)
        self.alias_nb_pages()
        self.set_title(f"{document_title(data)} {data['number']}".strip())
        self.set_author(data["seller"].get("name") or "")
        self.add_page()

    # -- page furniture -------------------------------------------------
    @property
    def content_width(self) -> float:
        return self.w - 2 * MARGIN

    def header(self):
        mark = None
        if self.data.get("preview"):
            mark = self.t["preview"]
        elif self.data.get("status") in (DocumentStatus.CANCELLED, DocumentStatus.REPLACED):
            mark = self.t[self.data["status"]]
        if not mark:
            return
        self.set_font(FONT, "B", 80)
        self.set_text_color(236)
        width = self.get_string_width(mark)
        with self.rotation(angle=35, x=self.w / 2, y=self.h / 2):
            self.text(self.w / 2 - width / 2, self.h / 2 + 12, mark)
        self.set_text_color(0)

    def footer(self):
        seller = self.data["seller"]
        text = (seller.get("document_footer") or "").strip()
        if not text:
            text = " · ".join(filter(None, [seller.get("name"), seller.get("website"), seller.get("email")]))
        self.set_y(-12)
        self.set_font(FONT, "", 7)
        self.set_text_color(130)
        self.set_x(MARGIN)
        self.cell(self.content_width - 26, 4, self.truncate(text.replace("\n", " · "), self.content_width - 26))
        self.cell(26, 4, f"{self.t['page']} {self.page_no()} / {{nb}}", align="R")
        self.set_text_color(0)

    def ensure_space(self, height: float) -> bool:
        if self.get_y() + height <= self.h - PAGE_BOTTOM:
            return False
        self.add_page()
        self.set_y(MARGIN)
        if self._table_columns:
            self._table_header()
        return True

    def wrap(self, text, width: float) -> list[str]:
        """Lines of `text` wrapped to `width` in the current font."""
        text = "" if text is None else str(text).strip()
        if not text:
            return []
        lines = []
        for paragraph in text.splitlines():
            if not paragraph.strip():
                lines.append("")
                continue
            lines.extend(self.multi_cell(width, 4, paragraph, align="L", dry_run=True, output="LINES"))
        return lines

    def truncate(self, text, width: float) -> str:
        text = "" if text is None else str(text)
        if self.get_string_width(text) <= width:
            return text
        while len(text) > 1 and self.get_string_width(text + "…") > width:
            text = text[:-1]
        return text + "…"

    def money(self, value) -> str:
        return fmt_money(value, self.currency, self.lang)

    def unit_money(self, value) -> str:
        """A unit price: up to four decimals, with the currency like every other amount."""
        return f"{fmt_unit_price(value, self.lang)} {currency_symbol(self.currency, self.lang)}".strip()

    def fit_cell(self, width: float, height: float, text: str, align: str = "R", min_size: float = 6.5):
        """A cell whose text gets smaller until it fits, so a long amount is never cut off."""
        original = self.font_size_pt
        size = original
        while size > min_size and self.get_string_width(text) > width - 2 * self.c_margin:
            size -= 0.5
            self.set_font_size(size)
        self.cell(width, height, text, align=align)
        if size != original:
            self.set_font_size(original)

    # -- sections -------------------------------------------------------
    def build(self) -> "DocumentPDF":
        self._title()
        self._parties()
        self._details()
        self._items()
        self._summary()
        self._closing()
        return self

    def _title(self):
        self.set_xy(MARGIN, MARGIN)
        self.set_font(FONT, "B", 17)
        self.cell(self.content_width * 0.64, 9, document_title(self.data))
        self.set_font(FONT, "B", 13)
        number = self.data.get("number")
        self.cell(0, 9, f"{self.t['number']} {number}" if number else "", align="R", new_x="LMARGIN", new_y="NEXT")
        self.ln(1.5)
        self.set_draw_color(30)
        self.set_line_width(0.5)
        self.line(MARGIN, self.get_y(), self.w - MARGIN, self.get_y())
        self.set_line_width(0.2)
        self.ln(5)

    def _party(self, x: float, y: float, width: float, label: str, party: dict, is_seller: bool) -> float:
        self.set_xy(x, y)
        self.set_font(FONT, "B", 7.5)
        self.set_text_color(125)
        self.cell(width, 4.5, label.upper())
        y += 5.5
        self.set_text_color(0)

        self.set_font(FONT, "B", 11)
        for line in self.wrap(party.get("name"), width):
            self.set_xy(x, y)
            self.cell(width, 5.4, line)
            y += 5.4
        y += 0.8

        city = " ".join(filter(None, [party.get("zip_code"), party.get("city")]))
        address = [party.get("contact_person"), party.get("street"), city, party.get("country")]
        ids = []
        if party.get("company_id"):
            ids.append(f"{self.t['company_id']}: {party['company_id']}")
        if party.get("vat_id"):
            ids.append(f"{self.t['vat_id']}: {party['vat_id']}")
        if is_seller and not self.vat_payer:
            ids.append(self.t["not_vat_payer"])

        self.set_font(FONT, "", 9)
        for text in filter(None, address):
            for line in self.wrap(text, width):
                self.set_xy(x, y)
                self.cell(width, 4.5, line)
                y += 4.5
        if ids:
            y += 1.2
            for text in ids:
                self.set_xy(x, y)
                self.cell(width, 4.5, text)
                y += 4.5

        contact = [party.get("email"), party.get("phone")]
        if is_seller:
            contact.append(party.get("website"))
        small = [" · ".join(filter(None, contact))]
        if is_seller:
            small.append(party.get("register_note"))
        small = [text for text in small if text]
        if small:
            y += 1.2
        self.set_font(FONT, "", 7.5)
        self.set_text_color(110)
        for text in small:
            for line in self.wrap(text, width):
                self.set_xy(x, y)
                self.cell(width, 3.8, line)
                y += 3.8
        self.set_text_color(0)
        return y

    def _parties(self):
        gap = 10
        width = (self.content_width - gap) / 2
        top = self.get_y()
        left = self._party(MARGIN, top, width, self.t["seller"], self.data["seller"], True)
        right = self._party(MARGIN + width + gap, top, width, self.t["customer"], self.data["customer"], False)
        self.set_y(max(left, right) + 5)

    def _key_values(self, x: float, y: float, width: float, pairs: list[tuple]) -> float:
        label_width = 34
        for label, value, strong in pairs:
            self.set_xy(x, y)
            self.set_font(FONT, "", 8)
            self.set_text_color(110)
            self.cell(label_width, 5, label)
            self.set_text_color(0)
            # Long values (an IBAN) shrink a little before they would get cut.
            size = 9.0
            self.set_font(FONT, "B" if strong else "", size)
            while size > 7.5 and self.get_string_width(str(value)) > width - label_width:
                size -= 0.5
                self.set_font_size(size)
            self.cell(width - label_width, 5, self.truncate(value, width - label_width))
            y += 5
        return y

    def _details(self):
        t, data, seller = self.t, self.data, self.data["seller"]
        order = data.get("order") or {}
        reference = [
            (t["order_number"], order.get("number"), False),
            (t["customer_reference"], order.get("customer_reference"), False),
        ]
        dates = [
            (t["issue_date"], fmt_date(data.get("issue_date"), self.lang), False),
            (t["due_date"], fmt_date(data.get("due_date"), self.lang), True),
            (t["taxable_date"], fmt_date(data.get("taxable_date"), self.lang), False),
            (t["valid_until"], fmt_date(data.get("valid_until"), self.lang), True),
        ]
        if self.payable:
            transfer = payment_method_of(data).get("is_transfer")
            left = [
                (t["payment_method"], payment_method_label(data), False),
                (t["bank_account"], seller.get("bank_account") if transfer else "", True),
                (t["bank"], seller.get("bank_name") if transfer else "", False),
                (t["iban"], printed_iban(seller, self.currency) if transfer else "", False),
                (t["swift"], seller.get("swift") if transfer else "", False),
                (t["variable_symbol"], data.get("variable_symbol"), True),
            ]
            right = dates + reference
        else:
            left, right = reference, dates

        gap = 10
        width = (self.content_width - gap) / 2
        top = self.get_y()
        self.set_draw_color(205)
        self.line(MARGIN, top, self.w - MARGIN, top)
        top += 3
        left_bottom = self._key_values(MARGIN, top, width, [pair for pair in left if pair[1]])
        right_bottom = self._key_values(MARGIN + width + gap, top, width, [pair for pair in right if pair[1]])
        self.set_y(max(left_bottom, right_bottom) + 4)

    def _item_columns(self) -> list[tuple]:
        """(key, label, width, align); the description takes whatever width is left."""
        t = self.t
        has_discount = any(to_decimal(item.get("discount_percent")) for item in self.data["items"])
        columns = [("quantity", t["quantity"], 16, "R"), ("unit", t["unit"], 12, "L"), ("unit_price", t["unit_price"], 30, "R")]
        if has_discount:
            columns.append(("discount", t["discount"], 14, "R"))
        if self.vat_payer:
            columns.append(("vat", t["vat"], 14, "R"))
        columns.append(("total", t["line_total_net"] if self.vat_payer else t["line_total"], 32, "R"))
        description_width = self.content_width - sum(column[2] for column in columns)
        return [("description", t["item"], description_width, "L")] + columns

    def _table_header(self):
        self.set_font(FONT, "B", 7.5)
        self.set_fill_color(236)
        self.set_text_color(70)
        self.set_x(MARGIN)
        for index, (_key, label, width, align) in enumerate(self._table_columns):
            self.cell(width, 6.5, f" {label}" if index == 0 else label, align=align, fill=True)
        self.ln(6.5)
        self.set_text_color(0)

    def _items(self):
        self._table_columns = self._item_columns()
        self.ensure_space(20)
        self._table_header()
        description_width = self._table_columns[0][2] - 3

        for item in self.data["items"]:
            # A line with sub-items names the price of each part in brackets; the price column
            # on the right holds one price for the whole line.
            extras = item.get("extras") or []
            name = item.get("name") or ""
            if extras:
                name = f"{name} ({self.unit_money(item.get('base_price'))})"
            self.set_font(FONT, "", 9)
            name_lines = self.wrap(name, description_width) or [""]
            self.set_font(FONT, "", 8)
            extra_lines = []
            for extra in extras:
                price = to_decimal(extra.get("unit_price"))
                text = f"{extra.get('name') or ''} ({self.unit_money(price)})" if price else extra.get("name") or ""
                wrapped = self.wrap(text, description_width - 4) or [""]
                extra_lines.extend((index == 0, line) for index, line in enumerate(wrapped))
            self.set_font(FONT, "", 7.5)
            note_lines = self.wrap(item.get("description"), description_width)
            height = 1.6 + len(name_lines) * 4.4 + len(extra_lines) * 3.9 + len(note_lines) * 3.6 + 1.6
            self.ensure_space(height)
            top = self.get_y()

            y = top + 1.6
            self.set_font(FONT, "", 9)
            for line in name_lines:
                self.set_xy(MARGIN + 1, y)
                self.cell(description_width, 4.4, line)
                y += 4.4
            self.set_font(FONT, "", 8)
            for first, line in extra_lines:
                if first:
                    self.set_xy(MARGIN + 2, y)
                    self.cell(3, 3.9, "•")
                self.set_xy(MARGIN + 5, y)
                self.cell(description_width - 4, 3.9, line)
                y += 3.9
            self.set_font(FONT, "", 7.5)
            self.set_text_color(105)
            for line in note_lines:
                self.set_xy(MARGIN + 1, y)
                self.cell(description_width, 3.6, line)
                y += 3.6
            self.set_text_color(0)

            values = {
                "quantity": fmt_quantity(item.get("quantity"), self.lang),
                "unit": item.get("unit") or "",
                "unit_price": self.unit_money(item.get("unit_price")),
                "discount": (
                    fmt_percent(item.get("discount_percent"), self.lang)
                    if to_decimal(item.get("discount_percent")) else ""
                ),
                "vat": fmt_percent(item.get("vat_rate"), self.lang),
                "total": self.money(item.get("total_net")),
            }
            self.set_font(FONT, "", 9)
            x = MARGIN + self._table_columns[0][2]
            for key, _label, width, align in self._table_columns[1:]:
                self.set_xy(x, top + 1.6)
                self.fit_cell(width, 4.4, values[key], align=align)
                x += width

            self.set_y(top + height)
            self.set_draw_color(222)
            self.line(MARGIN, self.get_y(), self.w - MARGIN, self.get_y())
        self._table_columns = None
        self.ln(5)

    def _summary_rows(self) -> tuple[list, tuple]:
        """Plain label/value rows above the grand total, and the grand total itself."""
        t, data = self.t, self.data
        rows = []
        advance = to_decimal(data.get("advance_deducted"))
        if advance > 0:
            if not self.vat_payer:
                rows.append((t["sum_total"], self.money(data["total"])))
            numbers = ", ".join(entry["number"] for entry in data.get("advances", []))
            rows.append((f"{t['advance_paid']} {numbers}".strip(), self.money(-advance)))
        if self.payable:
            grand_label = t["total_due"]
        else:
            grand_label = t["sum_with_vat"] if self.vat_payer else t["sum_total"]
        return rows, (grand_label, self.money(data["amount_due"] if self.payable else data["total"]))

    def _vat_recap_rows(self) -> list[tuple]:
        """Base, VAT and total per rate: what a tax document has to state."""
        if not self.vat_payer:
            return []
        data = self.data
        rows = [
            (fmt_percent(row["rate"], self.lang), row["base"], row["vat"], row["total"], False)
            for row in data.get("vat_breakdown", [])
        ]
        if len(rows) > 1:
            rows.append((self.t["sum_total"], data["total_net"], data["total_vat"], data["total"], True))
        return rows

    def _vat_recap(self, x: float, y: float, rows: list[tuple]) -> float:
        widths = (TOTALS_WIDTH - 74, 26, 22, 26)
        self.set_xy(x, y)
        self.set_font(FONT, "B", 7.5)
        self.set_text_color(110)
        headers = (self.t["vat_rate"], self.t["vat_base"], self.t["vat"], self.t["with_vat"])
        for index, (label, width) in enumerate(zip(headers, widths)):
            self.cell(width, 5, label, align="L" if index == 0 else "R")
        y += 5
        self.set_draw_color(205)
        self.line(x, y, x + TOTALS_WIDTH, y)
        y += 0.6
        self.set_text_color(0)
        for label, base, vat, total, strong in rows:
            self.set_xy(x, y)
            self.set_font(FONT, "B" if strong else "", 8.5)
            self.cell(widths[0], 5.2, label)
            for value, width in zip((base, vat, total), widths[1:]):
                self.fit_cell(width, 5.2, self.money(value))
            y += 5.2
        return y + 1.5

    def _notices(self) -> list[str]:
        notices = []
        if self.data["doc_type"] == DocumentType.PROFORMA:
            notices.append(self.t["proforma_notice"])
        if not self.vat_payer:
            notices.append(self.t["non_payer_notice"])
        if self.payable and to_decimal(self.data.get("advance_deducted")) > 0 and money(self.data["amount_due"]) <= 0:
            notices.append(self.t["do_not_pay"])
        return notices

    def _summary(self):
        rows, grand = self._summary_rows()
        payload = payment_qr_payload(self.data)
        notices = self._notices()
        recap = self._vat_recap_rows()
        totals_height = (len(recap) * 5.2 + 8 if recap else 0) + len(rows) * 5.6 + 12
        left_height = (QR_SIZE + 6 if payload else 0) + len(notices) * 5
        self.ensure_space(max(totals_height, left_height) + 4)
        top = self.get_y()

        # Left: payment QR and legal notices.
        left_width = self.content_width - TOTALS_WIDTH - 8
        y = top
        if payload:
            self.image(_qr_image(payload), x=MARGIN, y=y, w=QR_SIZE, h=QR_SIZE)
            self.set_xy(MARGIN, y + QR_SIZE + 0.5)
            self.set_font(FONT, "", 7)
            self.set_text_color(110)
            self.cell(QR_SIZE, 4, self.t["qr_payment"], align="C")
            self.set_text_color(0)
            y += QR_SIZE + 6
        self.set_font(FONT, "", 8.5)
        for notice in notices:
            for line in self.wrap(notice, left_width):
                self.set_xy(MARGIN, y)
                self.cell(left_width, 4.5, line)
                y += 4.5
        left_bottom = y

        # Right: totals.
        x = self.w - MARGIN - TOTALS_WIDTH
        y = self._vat_recap(x, top, recap) if recap else top
        for label, value in rows:
            self.set_xy(x, y)
            self.set_font(FONT, "", 9)
            self.set_text_color(70)
            self.cell(TOTALS_WIDTH - 36, 5.6, self.truncate(label, TOTALS_WIDTH - 36))
            self.set_text_color(0)
            self.cell(36, 5.6, value, align="R")
            y += 5.6
        y += 1.5
        self.set_fill_color(32)
        self.set_text_color(255)
        self.set_xy(x, y)
        self.set_font(FONT, "B", 10)
        self.cell(TOTALS_WIDTH - 44, 9.5, f" {grand[0]}", fill=True)
        self.set_font(FONT, "B", 12)
        self.cell(44, 9.5, f"{grand[1]} ", align="R", fill=True)
        self.set_text_color(0)
        y += 9.5

        self.set_y(max(left_bottom, y) + 7)

    def _closing(self):
        note = (self.data.get("note") or "").strip()
        if note:
            self.set_font(FONT, "", 9)
            for line in self.wrap(note, self.content_width):
                self.ensure_space(4.8)
                self.set_x(MARGIN)
                self.cell(self.content_width, 4.8, line, new_x="LMARGIN", new_y="NEXT")
            self.ln(4)
        if self.data.get("issued_by"):
            self.ensure_space(6)
            self.set_font(FONT, "", 8.5)
            self.set_text_color(90)
            self.set_x(MARGIN)
            self.cell(self.content_width, 5, f"{self.t['issued_by']}: {self.data['issued_by']}")
            self.set_text_color(0)


def render_document(document: OrderDocument, preview: bool = False) -> bytes:
    return bytes(DocumentPDF(document_render_data(document, preview)).build().output())


# -- delivery note --------------------------------------------------------

def delivery_render_data(delivery: Delivery) -> dict:
    """A dispatched delivery prints its frozen snapshot; a draft is a preview of the order as it is."""
    from .deliveries import build_delivery_snapshot

    preview = delivery.status == DeliveryStatus.DRAFT or not delivery.snapshot
    snapshot = build_delivery_snapshot(delivery) if preview else delivery.snapshot
    return {
        **snapshot,
        "doc_type": "delivery",
        "currency": "",
        "number": delivery.number,
        "status": delivery.status,
        "dispatch_date": delivery.dispatch_date,
        "preview": preview,
        # Parcels stay live: tracking numbers often come after dispatch.
        "parcels": [
            {"tracking_number": parcel.tracking_number, "link": parcel.link, "note": parcel.note}
            for parcel in delivery.parcels.all()
        ],
    }


def delivery_filename(delivery: Delivery) -> str:
    title = LABELS.get(delivery.order.language, LABELS["cs"])["delivery"]
    return f"{slugify(title)}-{slugify(delivery.number) or 'preview'}.pdf"


class DeliveryNotePDF(DocumentPDF):
    """The delivery note: same look as the other documents, quantities instead of prices."""

    def build(self) -> "DeliveryNotePDF":
        self._title()
        self._parties()
        self._details()
        self._parcels()
        self._items()
        self._closing()
        return self

    def _details(self):
        t, data = self.t, self.data
        order = data.get("order") or {}
        address = data.get("address") or {}
        gap = 10
        width = (self.content_width - gap) / 2
        top = self.get_y()
        self.set_draw_color(205)
        self.line(MARGIN, top, self.w - MARGIN, top)
        top += 3

        # Where the goods go, on the left.
        y = top
        self.set_xy(MARGIN, y)
        self.set_font(FONT, "B", 7.5)
        self.set_text_color(125)
        self.cell(width, 4.5, t["deliver_to"].upper())
        self.set_text_color(0)
        y += 5.5
        city = " ".join(filter(None, [address.get("zip_code"), address.get("city")]))
        phone = f"{t['phone']} {address['phone']}" if address.get("phone") else ""
        rows = [
            (address.get("recipient"), "B", 10),
            (address.get("contact_person"), "", 9),
            (address.get("street"), "", 9),
            (city, "", 9),
            (address.get("country"), "", 9),
            (phone, "", 9),
        ]
        for text, style, size in rows:
            if not text:
                continue
            self.set_font(FONT, style, size)
            for line in self.wrap(text, width):
                self.set_xy(MARGIN, y)
                self.cell(width, 4.8, line)
                y += 4.8
        left_bottom = y

        right = [
            (t["dispatch_date"], fmt_date(data.get("dispatch_date"), self.lang), True),
            (t["order_number"], order.get("number"), False),
            (t["customer_reference"], order.get("customer_reference"), False),
            (t["carrier"], data.get("carrier"), False),
        ]
        right_bottom = self._key_values(MARGIN + width + gap, top, width, [pair for pair in right if pair[1]])
        self.set_y(max(left_bottom, right_bottom) + 4)

    def _parcels(self):
        parcels = [parcel for parcel in self.data.get("parcels") or [] if parcel.get("tracking_number") or parcel.get("link")]
        if not parcels:
            return
        t = self.t
        self.ensure_space(12)
        self.set_x(MARGIN)
        self.set_font(FONT, "B", 7.5)
        self.set_text_color(125)
        self.cell(self.content_width, 5, t["parcels"].upper(), new_x="LMARGIN", new_y="NEXT")
        self.set_text_color(0)
        qr = 14
        for index, parcel in enumerate(parcels, start=1):
            link = parcel.get("link") or ""
            height = qr + 2 if link else 6
            self.ensure_space(height)
            top = self.get_y()
            x = MARGIN
            if link:
                self.image(_qr_image(link), x=x, y=top, w=qr, h=qr, link=link)
                x += qr + 3
            self.set_xy(x, top + (qr / 2 - 4 if link else 0.5))
            self.set_font(FONT, "B", 9.5)
            label = f"{t['parcel']} {index}: {parcel.get('tracking_number') or ''}".strip()
            self.cell(self.content_width - (x - MARGIN), 5, label, link=link or "")
            if link or parcel.get("note"):
                self.set_xy(x, top + (qr / 2 + 1 if link else 5.5))
                self.set_font(FONT, "", 7.5)
                self.set_text_color(90)
                small = " · ".join(filter(None, [parcel.get("note"), link]))
                self.cell(self.content_width - (x - MARGIN), 4, self.truncate(small, self.content_width - (x - MARGIN)), link=link or "")
                self.set_text_color(0)
            self.set_y(top + height)
        self.ln(3)

    def _item_columns(self) -> list[tuple]:
        t = self.t
        columns = [("quantity", t["quantity"], 20, "R"), ("unit", t["unit"], 12, "L")]
        if self.data.get("partial"):
            columns += [("ordered", t["ordered"], 22, "R"), ("left", t["left"], 26, "R")]
        description_width = self.content_width - sum(column[2] for column in columns)
        return [("description", t["item"], description_width, "L")] + columns

    def _items(self):
        self._table_columns = self._item_columns()
        self.ensure_space(20)
        self._table_header()
        description_width = self._table_columns[0][2] - 3
        for item in self.data["items"]:
            self.set_font(FONT, "", 9)
            name_lines = self.wrap(item.get("name"), description_width) or [""]
            self.set_font(FONT, "", 8)
            extra_lines = []
            for extra in item.get("extras") or []:
                wrapped = self.wrap(extra, description_width - 4) or [""]
                extra_lines.extend((index == 0, line) for index, line in enumerate(wrapped))
            self.set_font(FONT, "", 7.5)
            note_lines = self.wrap(item.get("note"), description_width)
            height = 1.6 + len(name_lines) * 4.4 + len(extra_lines) * 3.9 + len(note_lines) * 3.6 + 1.6
            self.ensure_space(height)
            top = self.get_y()
            y = top + 1.6
            self.set_font(FONT, "", 9)
            for line in name_lines:
                self.set_xy(MARGIN + 1, y)
                self.cell(description_width, 4.4, line)
                y += 4.4
            self.set_font(FONT, "", 8)
            for first, line in extra_lines:
                if first:
                    self.set_xy(MARGIN + 2, y)
                    self.cell(3, 3.9, "•")
                self.set_xy(MARGIN + 5, y)
                self.cell(description_width - 4, 3.9, line)
                y += 3.9
            self.set_font(FONT, "", 7.5)
            self.set_text_color(105)
            for line in note_lines:
                self.set_xy(MARGIN + 1, y)
                self.cell(description_width, 3.6, line)
                y += 3.6
            self.set_text_color(0)

            values = {
                "quantity": fmt_quantity(item.get("quantity"), self.lang),
                "unit": item.get("unit") or "",
                "ordered": fmt_quantity(item.get("ordered"), self.lang),
                "left": fmt_quantity(item.get("left"), self.lang) if to_decimal(item.get("left")) else "–",
            }
            x = MARGIN + self._table_columns[0][2]
            for key, _label, width, align in self._table_columns[1:]:
                self.set_font(FONT, "B" if key == "quantity" else "", 9)
                self.set_xy(x, top + 1.6)
                self.fit_cell(width, 4.4, values[key], align=align)
                x += width
            self.set_y(top + height)
            self.set_draw_color(222)
            self.line(MARGIN, self.get_y(), self.w - MARGIN, self.get_y())
        self._table_columns = None
        self.ln(5)

    def _closing(self):
        if self.data.get("partial"):
            self.ensure_space(6)
            self.set_font(FONT, "", 8.5)
            self.set_x(MARGIN)
            self.cell(self.content_width, 5, self.t["partial_notice"], new_x="LMARGIN", new_y="NEXT")
            self.ln(2)
        super()._closing()
        # Room for the customer's signature on handover.
        self.ensure_space(22)
        self.ln(12)
        x = self.w - MARGIN - 80
        self.set_draw_color(150)
        self.line(x, self.get_y(), self.w - MARGIN, self.get_y())
        self.set_xy(x, self.get_y() + 1)
        self.set_font(FONT, "", 7.5)
        self.set_text_color(110)
        self.cell(80, 4, self.t["received_by"], align="C")
        self.set_text_color(0)


def render_delivery_note(delivery: Delivery) -> bytes:
    return bytes(DeliveryNotePDF(delivery_render_data(delivery)).build().output())
