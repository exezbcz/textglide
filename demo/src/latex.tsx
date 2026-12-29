import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./site.css";
import { LatexPreview } from "./LatexPreview";

createRoot(document.querySelector("#preview")!).render(<LatexPreview />);
