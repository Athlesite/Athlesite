import { createContext, useContext } from "react";

/**
 * Where this Studio runs. "lab": the development lab, whose words say that nothing is real. "app": the product, whose words say
 * what is true for an athlete, and which offers no box that a private draft cannot keep.
 */
export type StudioPlace = "lab" | "app";

export const PlaceContext = createContext<StudioPlace>("lab");
export const usePlace = (): StudioPlace => useContext(PlaceContext);
