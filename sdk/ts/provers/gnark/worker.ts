import { serve } from "../shared/worker.ts";
import { prove } from "./engine.ts";

serve(prove);
