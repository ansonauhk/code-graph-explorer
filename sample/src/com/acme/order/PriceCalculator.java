package com.acme.order;
public class PriceCalculator {
  long price(int qty) { int unit = 10; return (long) qty * unit; }
  String format(String s) { return "#" + s; }
  void audit(String s) { System.out.println(s); }
}
