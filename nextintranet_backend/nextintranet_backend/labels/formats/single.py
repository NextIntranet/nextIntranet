from fpdf import FPDF
from nextintranet_backend.labels.base import (
    DEFAULT_FONT_FAMILY,
    LabelFormatGenerator,
    ensure_unicode_fonts,
)


class SingleLabelGenerator(LabelFormatGenerator):
    """Generator for single labels (one label per page)."""
    
    def __init__(self, width_mm=63.5, height_mm=38.1, color_mode='color', size_from_template=False):
        super().__init__(width_mm, height_mm, color_mode)
        # When True, each page takes the size of its label template's canvas
        # (a roll printer feeds exactly one label per page, so the page must be
        # the label). An explicitly requested width/height turns this off.
        self.size_from_template = size_from_template
        print(f"SingleLabelGenerator: Initialized with width={width_mm}mm, height={height_mm}mm, color_mode={color_mode}")
    
    def _create_pdf(self):
        """Create a PDF document for single labels."""
        print(f"SingleLabelGenerator: Creating PDF with format ({self.width_mm}mm x {self.height_mm}mm)")
        # Use landscape orientation for packet labels
        self.pdf = FPDF(unit='mm', format=self._page_format(self.width_mm, self.height_mm))
        self.pdf.set_auto_page_break(auto=False, margin=0)
        self.pdf.set_margins(0, 0, 0)
        ensure_unicode_fonts(self.pdf)
        
    @staticmethod
    def _page_format(width_mm, height_mm):
        # fpdf2 reads format as (width, height) in portrait orientation, so
        # passing the label's own width and height keeps both portrait and
        # landscape labels the right way round.
        return (width_mm, height_mm)

    def _label_size(self, label_type):
        if self.size_from_template:
            generator = self.content_generators.get(label_type)
            size = getattr(generator, 'canvas_size', None)
            if size:
                return size
        return self.width_mm, self.height_mm

    def generate_pdf(self, data):
        """Generate a PDF with single labels."""
        print(f"SingleLabelGenerator: Generating PDF for {len(data)} items")
        self._create_pdf()
        
        for idx, record in enumerate(data):
            print(f"SingleLabelGenerator: Processing item {idx+1}/{len(data)}")
            type = record.get('type', None)

            print(f"SingleLabelGenerator: Processing item {idx+1}/{len(data)}: type={type}")
            width_mm, height_mm = self._label_size(type)
            self.pdf.add_page(format=self._page_format(width_mm, height_mm))
            
            # Generate content based on the label type
            if type in self.content_generators:
                print(f"SingleLabelGenerator: Using registered generator for '{type}'")
                label_data = record.get('data', record)
                # Pass label dimensions to the content generator
                self.content_generators[type].generate_label_content(
                    self.pdf, 
                    label_data,
                    label_width=width_mm,
                    label_height=height_mm
                )
            else:
                print(f"SingleLabelGenerator: No registered generator for '{type}', using default")
                # Default label handling
                self.pdf.set_font(DEFAULT_FONT_FAMILY, 'B', 12)
                self.pdf.cell(0, 10, f"Label: {type}", 0, 1, 'C')
                self.pdf.set_font(DEFAULT_FONT_FAMILY, '', 10)
                self.pdf.cell(0, 10, f"Data: {record}", 0, 1, 'L')
        
        print("SingleLabelGenerator: PDF generation complete")        
        return self.output()
