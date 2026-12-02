import { createContext, useContext } from 'react';

export const BlockExpandedContext = createContext(false);
export const useBlockExpanded = () => useContext(BlockExpandedContext);
