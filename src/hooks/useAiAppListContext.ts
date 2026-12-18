import AiAppListContext from "@app/contexts/aiAppListContext";
import { useContext } from "react";

export function useAiAppListContext() {
    const context = useContext(AiAppListContext);
    if (context === undefined) {
        throw new Error(
            "useAiAppListContext must be used within an AiAppListProvider"
        );
    }
    return context;
}
