import { createContext } from "react";
import type { AiAppListDetail } from "@server/routers/aiGovernance/types";

export type AiAppListContextType = {
    list: AiAppListDetail;
    updateList: (updated: Partial<AiAppListDetail>) => void;
};

const AiAppListContext = createContext<AiAppListContextType | undefined>(
    undefined
);

export default AiAppListContext;
