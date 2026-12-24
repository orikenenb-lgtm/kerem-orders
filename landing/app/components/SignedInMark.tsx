import { SESSION_KEY } from "../../lib/supabaseUrl";
import HtmlScript from "./HtmlScript";

// For the home page. Its HTML is the same for everybody, and a customer who comes
// back would see the buttons of a guest until the code runs. So both are in the
// HTML, a mark is set before anything is painted, and LandingV2.module.css shows
// the ones that are his. Only what is SHOWN: who he is, lib/identity.ts decides.
//
// The categories and products lead to the catalogue of a guest (/view/, no prices).
// If he presses one before the code is here, it takes him to his own, as it does afterwards.
const CODE = `try{if(localStorage.getItem(${JSON.stringify(SESSION_KEY)})){document.documentElement.dataset.signedIn=1;addEventListener("click",function(e){var a=!window.ktRuns&&e.target.closest&&e.target.closest('a[href*="/view/"],a[href*="/p/"]');if(a)a.href=a.href.replace("/view/","/catalog/").replace(/\\/p\\/([^/]+)\\/$/,"/product/?id=$1")},true)}}catch(e){}`;

export default function SignedInMark() {
  return <HtmlScript code={CODE} />;
}
