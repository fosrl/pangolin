import IdpContext from "@app/contexts/idpContext";
import { useContext } from "react";

export function useIdpContext() {
    const context = useContext(IdpContext);
    if (context === undefined) {
        throw new Error("useIdpContext must be used within an IdpProvider");
    }
    return context;
}
