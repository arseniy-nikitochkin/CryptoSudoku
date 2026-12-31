import { serve } from "@sudoku-bounty/sdk/provers/shared";
import { prove } from "./engine.ts";

serve(prove);
