package com.acme.order;
public abstract class BaseService {
  protected void validate(Order o) { if (o.getQty() <= 0) throw new IllegalArgumentException(); }
  public static class Audit { static void log(String s) { System.out.println(s); } }
}
