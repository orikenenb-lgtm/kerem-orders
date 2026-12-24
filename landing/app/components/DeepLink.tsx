import { featureFlags } from "../../lib/featureFlags";
import HtmlScript from "./HtmlScript";

// For the pages that have products in their HTML. A link with ?cat= wants others,
// and the browser would show the wrong ones until the code runs. So a mark is set
// before anything is painted, and PublicCatalog.module.css hides the list under it.
// useUrlCategory() takes it away together with the right category.
export default function DeepLink() {
  if (!featureFlags.ff_local_catalog) return null; // the old pages know nothing of the mark
  return <HtmlScript code="if(/[?&]cat=./.test(location.search))document.documentElement.dataset.deep=1" />;
}
