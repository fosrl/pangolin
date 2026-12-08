import { redirect } from "next/navigation";

// IdPs are created from a dialog on the list page (`?create=1` opens it)
export default function Page() {
    redirect("/admin/idp?create=1");
}
