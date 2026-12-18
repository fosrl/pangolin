"use client";

import AiAppListContext from "@app/contexts/aiAppListContext";
import type { AiAppListDetail } from "@server/routers/aiGovernance/types";
import { useEffect, useState } from "react";

type AiAppListProviderProps = {
    children: React.ReactNode;
    list: AiAppListDetail;
};

export function AiAppListProvider({
    children,
    list: serverList
}: AiAppListProviderProps) {
    const [list, setList] = useState<AiAppListDetail>(serverList);

    useEffect(() => {
        setList(serverList);
    }, [serverList]);

    const updateList = (updated: Partial<AiAppListDetail>) => {
        setList((prev) => ({ ...prev, ...updated }));
    };

    return (
        <AiAppListContext.Provider value={{ list, updateList }}>
            {children}
        </AiAppListContext.Provider>
    );
}

export default AiAppListProvider;
