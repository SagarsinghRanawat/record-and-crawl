/** Something this program will not do, or cannot do now, said in words the agent can act on. */
export class Refusal extends Error {
  override name = "Refusal";
}
