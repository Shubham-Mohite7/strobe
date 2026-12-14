`timescale 1ns/1ps

module tb;
  reg  [3:0] a, b;
  reg        cin;
  wire [3:0] s;
  wire       cout;

  std_Adder4_CLA dut (
    .A0(a[0]), .B0(b[0]), .A1(a[1]), .B1(b[1]),
    .A2(a[2]), .B2(b[2]), .A3(a[3]), .B3(b[3]),
    .Cin(cin),
    .S0(s[0]), .S1(s[1]), .S2(s[2]), .S3(s[3]),
    .Cout(cout)
  );

  integer i, errors;
  reg [4:0] expected;

  initial begin
    errors = 0;
    for (i = 0; i < 512; i = i + 1) begin
      {cin, a, b} = i;
      #10;
      expected = a + b + cin;
      // !== also catches x and z
      if ({cout, s} !== expected) begin
        errors = errors + 1;
        $display("FAIL a=%b b=%b cin=%b got=%b expected=%b",
                 a, b, cin, {cout, s}, expected);
      end
    end
    if (errors == 0) $display("PASS: all 512 cases");
    else             $display("%0d of 512 cases failed", errors);
    $finish;
  end
endmodule
