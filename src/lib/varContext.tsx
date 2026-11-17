import { createContext, useContext } from 'react';
import type { VarMap } from '../../shared/resolver';

/** Variables visible to the active request (environment > collection > globals). */
export const VarContext = createContext<VarMap>(new Map());
export const useVars = () => useContext(VarContext);
